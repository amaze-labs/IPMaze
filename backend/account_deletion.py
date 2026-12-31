"""Deleting your own account (#681): what goes with it, and which
confirmations it takes. The routes are in `routers/account_deletion.py`."""

import asyncio
import hashlib
import hmac
import secrets
from collections.abc import Collection
from contextlib import suppress
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from uuid import UUID

from fastapi import BackgroundTasks, Request, Response
from sqlalchemy import or_, update as sql_update
from sqlmodel import Session, select

import account_schedule
import mailer
import rate_limit
from api_errors import api_error
from db_lock import hold_and_refresh, lock_row, lock_rows
from audit import record_audit
from dependencies import SECRET_KEY, engine, verify_password
from identity_proof import check_passkey, hold_while_signed_in, spend_code, throttle_proofs
from logging_config import get_logger, log_failure
from models import DeletionStep as Step
from models import (
    OWNED_MODELS,
    ROLE_ADMIN,
    AccountDeletionProgress,
    AccountDeletionProof,
    AccountDeletionStep,
    DeletionDates,
    Tenant,
    TenantMembership,
    User,
    UserPasskey,
    current,
    nobody_owning,
    owning,
    owns,
)
from routers._iface_wifi import hold_wifi_links
from tenant_access import remove_ended_members

log = get_logger("account_deletion")

# How long a confirmation, and an emailed code, is good for.
PROOF_TTL = timedelta(minutes=15)
EMAIL_CODE_TRIES = 5
# How far ahead `active_until` may be.
ACTIVE_UNTIL_MAX = timedelta(days=400)
# How often the accounts whose wait is over are looked for.
JOB_INTERVAL = timedelta(hours=1)


@dataclass(frozen=True)
class WorkspaceFate:
    tenant: Tenant
    # No other owner stays: it goes with the account, whoever else is an admin.
    deleted: bool
    other_members: int
    other_admins: int
    # When the other owners are all going too, the day of the last of them:
    # the workspace doesn't go before it.
    others_until: datetime | None = None

    @property
    def goes_now(self) -> bool:
        """Nobody at all is left who owns it."""
        return self.deleted and self.others_until is None


def workspaces_of(session: Session, user_id: UUID) -> list[WorkspaceFate]:
    """The shared workspaces the user is in, by name."""
    mine = select(TenantMembership.tenant_id).where(TenantMembership.user_id == user_id, current())
    members: dict[UUID, list[tuple[TenantMembership, datetime | None]]] = {}
    for row, delete_after in session.exec(
        select(TenantMembership, User.delete_after)
        .join(User, User.id == TenantMembership.user_id)
        .where(TenantMembership.tenant_id.in_(mine), current())
    ):
        members.setdefault(row.tenant_id, []).append((row, delete_after))
    tenants = session.exec(select(Tenant).where(Tenant.id.in_(mine))).all()
    return [
        _fate(tenant, members[tenant.id], user_id)
        for tenant in sorted(tenants, key=lambda t: (t.name.casefold(), t.name))
    ]


def _fate(
    tenant: Tenant, members: list[tuple[TenantMembership, datetime | None]], user_id: UUID
) -> WorkspaceFate:
    marked = any(owns(m) for m, _ in members)
    # As `owned_by`: with nobody marked, every admin.
    owners = {
        m.user_id: day for m, day in members if (owns(m) if marked else m.role == ROLE_ADMIN)
    }
    others = [day for owner, day in owners.items() if owner != user_id]
    deleted = user_id in owners and None not in others
    return WorkspaceFate(
        tenant=tenant,
        deleted=deleted,
        other_members=len(members) - 1,
        other_admins=sum(m.role == ROLE_ADMIN and m.user_id != user_id for m, _ in members),
        others_until=max(others, default=None) if deleted else None,
    )


def _has_proven_address(user: User) -> bool:
    """An address nobody proved could be anybody's; the provider vouches for
    its own."""
    return bool(user.email and (user.email_verified_at or not user.password_hash))


def required_steps(session: Session, user: User) -> list[Step]:
    """The confirmations, in the order they are asked: only what the account
    has. One without a password (an identity provider's) types its username,
    and has no second factor here: the provider checks it."""
    steps: list[Step] = ["password" if user.password_hash else "username"]
    if user.password_hash:
        if user.mfa_enabled:
            steps.append("code")
        elif session.exec(select(UserPasskey.id).where(UserPasskey.user_id == user.id)).first():
            steps.append("passkey")
    if mailer.configured() and _has_proven_address(user):
        steps.append("email")
    return steps


# ---------------------------------------------------------------------
# The wait
# ---------------------------------------------------------------------

def deletion_dates(active_until: datetime | None) -> DeletionDates | None:
    """What a deletion confirmed now would write on the account; None = there
    is nothing to wait for, it goes at once."""
    now = datetime.now(timezone.utc)
    if active_until is None:
        if not account_schedule.GRACE_DAYS:
            return None
        start = now
    elif now < active_until <= now + ACTIVE_UNTIL_MAX:
        start = active_until.astimezone(timezone.utc)
    else:
        raise api_error("active_until_invalid", days=ACTIVE_UNTIL_MAX.days)
    return DeletionDates(
        suspended_from=start, delete_after=start + timedelta(days=account_schedule.GRACE_DAYS)
    )


def scheduled_dates(user: User) -> DeletionDates | None:
    if user.delete_after is None:
        return None
    return DeletionDates(suspended_from=user.suspended_from, delete_after=user.delete_after)


def _refuse_scheduled(user: User) -> None:
    if user.delete_after is not None:
        raise api_error("account_deletion_scheduled")


def refuse_if_scheduled(session: Session, user_id: UUID) -> None:
    """Before the user opens a workspace: it would go with the account without
    having been in the list they confirmed. Holds the user until the commit, so
    a deletion confirmed meanwhile waits, then finds the workspace."""
    user = session.get(User, user_id)
    if user is None:
        raise api_error("user_not_found")
    hold_and_refresh(session, user)
    _refuse_scheduled(user)


# ---------------------------------------------------------------------
# The confirmations. What was passed is kept in `account_deletion_proof`: a
# two-factor code works once, so they can't all be sent again at the end.
# ---------------------------------------------------------------------

def _session_id(request: Request) -> str:
    return request.state.session_token.get("jti") or ""


def _proof(request: Request, session: Session, user: User) -> AccountDeletionProof | None:
    """What this session confirmed and still counts, as the database has it."""
    proof = session.get(AccountDeletionProof, user.id, populate_existing=True)
    if (
        proof is None
        or proof.jti != _session_id(request)
        or proof.expires_at <= datetime.now(timezone.utc)
    ):
        return None
    return proof


def missing_step(request: Request, session: Session, user: User) -> Step | None:
    """The first confirmation the account asks for NOW that this session
    hasn't passed, or None. What was asked before doesn't matter: a second
    factor added meanwhile is missing."""
    steps = required_steps(session, user)
    proof = _proof(request, session, user)
    if proof is None:
        return steps[0]
    passed = {
        "password": True,
        "username": True,
        "code": proof.factor_passed,
        "passkey": proof.factor_passed,
        "email": proof.email_passed and proof.email_address == user.email,
    }
    return next((step for step in steps if not passed[step]), None)


def _code_hash(user: User, jti: str, code: str) -> str:
    """Keyed: six digits are found in no time from a plain hash of them."""
    message = f"account-deletion:{user.id}:{jti}:{code}"
    return hmac.new(SECRET_KEY.encode(), message.encode(), hashlib.sha256).hexdigest()


def _email_text(user: User, code: str) -> str:
    advice = "don't share it and change your password" if user.password_hash else "don't share it"
    return (
        f"Hi {user.username},\n\n"
        f"{code} is the code to delete your IPMaze account. It works for 15 minutes.\n\n"
        f"If it wasn't you, {advice}: somebody is\n"
        "signed in to your account.\n"
    )


def _send_code(background: BackgroundTasks, user: User, proof: AccountDeletionProof) -> bool:
    """A new code in place of the one before, or False when the address has
    had too many: the one before, if any, stays as it is."""
    if not rate_limit.mail_allowed("deletion", user.email):
        log.warning("Deletion code not sent to user_id=%s: over the mail limit", user.id)
        return False
    code = f"{secrets.randbelow(10**6):06d}"
    proof.email_code_hash = _code_hash(user, proof.jti, code)
    proof.email_address = user.email
    proof.email_passed = False
    proof.email_tries = 0
    proof.expires_at = datetime.now(timezone.utc) + PROOF_TTL
    background.add_task(
        mailer.send, user.email, "Your code to delete your IPMaze account", _email_text(user, code)
    )
    return True


def _check_email_code(
    session: Session, user: User, proof: AccountDeletionProof, code: str
) -> None:
    """The caller holds the user's row, so two tries at once count as two."""
    if (
        proof.email_code_hash is None
        or proof.email_address != user.email
        or proof.email_tries >= EMAIL_CODE_TRIES
    ):
        raise api_error("account_deletion_email_code_spent")
    if not hmac.compare_digest(proof.email_code_hash, _code_hash(user, proof.jti, code)):
        proof.email_tries += 1
        session.add(proof)
        # Before the refusal, which would undo it.
        session.commit()
        raise api_error("account_deletion_email_code_invalid")
    proof.email_passed = True


def _start(request: Request, session: Session, user: User, body: AccountDeletionStep) -> None:
    """The first confirmation. It starts over whatever was passed before."""
    given: Step = "password" if body.password is not None else "username"
    first: Step = "password" if user.password_hash else "username"
    if given != first:
        raise api_error("account_deletion_proof_required", step=first)
    checked = user.password_hash
    if given == "password":
        rate_limit.enforce(rate_limit.account_reauth_limiter, f"reauth:{user.id}")
        if not verify_password(body.password, checked):
            raise api_error("current_password_incorrect")
    else:
        throttle_proofs(user)
        if body.username != user.username:
            raise api_error("account_deletion_username_mismatch")
    hold_while_signed_in(request, session, user)
    _refuse_scheduled(user)
    if user.password_hash != checked:
        raise api_error("current_password_incorrect")
    before = session.get(AccountDeletionProof, user.id, populate_existing=True)
    if before is not None:
        session.delete(before)
        session.flush()
    session.add(AccountDeletionProof(
        user_id=user.id, jti=_session_id(request), expires_at=datetime.now(timezone.utc) + PROOF_TTL,
    ))
    session.flush()


def _require_due(
    request: Request, session: Session, user: User, body: AccountDeletionStep
) -> Step | None:
    """The step that is due, when `body` is an answer to it; None when none is.
    A recovery code does in place of a passkey, never the other way round."""
    due = missing_step(request, session, user)
    if body.code is not None:
        answers = ("code", "passkey")
    elif body.passkey is not None:
        answers = ("passkey",)
    else:
        answers = ("email",)
    if due is not None and due not in answers:
        raise api_error("account_deletion_proof_required", step=due)
    return due


def take_step(
    request: Request, response: Response, background: BackgroundTasks,
    session: Session, user: User, body: AccountDeletionStep,
) -> AccountDeletionProgress:
    """Check one confirmation and say which comes next; when that is the email
    code, send it. A password or a username starts over, anything else must be
    what is due: a code sent too early is refused, not spent. The caller
    commits."""
    _refuse_scheduled(user)
    if body.password is not None or body.username is not None:
        _start(request, session, user, body)
    else:
        throttle_proofs(user)
        if _require_due(request, session, user, body) is None:
            return AccountDeletionProgress(next=None, email_sent=None)
        if body.passkey is not None:
            check_passkey(request, response, session, user, body.passkey)
        elif body.code is not None and spend_code(session, user, body.code) is None:
            raise api_error("mfa_invalid_code", status_code=403)
        hold_while_signed_in(request, session, user)
        _refuse_scheduled(user)
        # Again, on what is held: another request may have started over.
        if _require_due(request, session, user, body) is None:
            return AccountDeletionProgress(next=None, email_sent=None)
        proof = _proof(request, session, user)
        if body.email_code is not None:
            _check_email_code(session, user, proof, body.email_code)
        elif not body.send_email:
            proof.factor_passed = True
        if not body.send_email:
            proof.email_code_hash = None
            proof.expires_at = datetime.now(timezone.utc) + PROOF_TTL
        session.add(proof)
        session.flush()

    due = missing_step(request, session, user)
    sent = None
    if due == "email":
        proof = _proof(request, session, user)
        sent = _send_code(background, user, proof)
        session.add(proof)
    return AccountDeletionProgress(next=due, email_sent=sent)


# ---------------------------------------------------------------------
# The deletion
# ---------------------------------------------------------------------

def owned_by(session: Session, user_id: UUID) -> set[UUID]:
    """The workspaces the user is an owner of. Where nobody is marked as one
    (`name_missing_owners`) its admins count: or the last of them could go, and
    leave a workspace nobody can ever be named in."""
    return set(session.exec(
        select(TenantMembership.tenant_id).where(
            TenantMembership.user_id == user_id,
            TenantMembership.role == ROLE_ADMIN,
            or_(owning(), nobody_owning()),
        )
    ))


def name_owners(session: Session, tenant_ids: Collection[UUID]) -> bool:
    """Write that down: the admins of those of these tenants that have no owner
    become its owners. Whether there was one. The caller holds the tenants,
    reads the memberships after this, and commits."""
    return session.exec(
        sql_update(TenantMembership)
        .where(
            TenantMembership.tenant_id.in_(tenant_ids),
            TenantMembership.role == ROLE_ADMIN,
            nobody_owning(),
        )
        .values(is_owner=True)
        .execution_options(synchronize_session=False)
    ).rowcount > 0


def _hold(session: Session, user_id: UUID) -> set[UUID]:
    """Hold the account and every workspace it owns until the commit, and say
    which: the caller reads them again, one may have been added while it
    waited. Of the last two owners of a workspace deleting their accounts at
    once, the second waits here and finds itself the only one (#452).

    The workspaces, then the account: naming an owner takes the two in this
    order (`add_owner`, `routers/tenants.py`)."""
    held = owned_by(session, user_id)
    lock_rows(session, Tenant, Tenant.id.in_(held))
    name_owners(session, held)
    # A full lock, unlike everywhere else: a membership being added references
    # this row, and has to wait too.
    lock_row(session, User, user_id)
    return held


def hold_account(request: Request, session: Session, user: User) -> list[WorkspaceFate]:
    """`_hold` for a request: its session must still be open, and nothing
    scheduled yet. Says what goes with the account."""
    held = _hold(session, user.id)
    hold_while_signed_in(request, session, user)
    _refuse_scheduled(user)
    if owned_by(session, user.id) != held:
        raise api_error("account_deletion_changed")
    return workspaces_of(session, user.id)


def schedule(session: Session, user: User, dates: DeletionDates) -> None:
    """Write the two dates. The confirmations are used up: deleting after a
    cancel takes them again. The caller holds the account (`hold_account`),
    and commits."""
    user.suspended_from = dates.suspended_from
    user.delete_after = dates.delete_after
    session.add(user)
    proof = session.get(AccountDeletionProof, user.id)
    if proof is not None:
        session.delete(proof)


def cancel(session: Session, user: User) -> bool:
    """Undo `schedule`; False when nothing was scheduled. The workspaces have
    nothing to undo. The caller holds the user's row, and commits."""
    if user.delete_after is None:
        return False
    user.suspended_from = user.delete_after = None
    session.add(user)
    return True


def named(fates: list[WorkspaceFate]) -> list[dict]:
    """Workspaces, as the audit log keeps them."""
    return [{"id": str(fate.tenant.id), "name": fate.tenant.name} for fate in fates]


def _closing_text(name: str, closing: account_schedule.Closing) -> str:
    def day(moment: datetime) -> str:
        moment = moment.astimezone(timezone.utc)
        return f"{moment.day} {moment:%B %Y}"

    read_only = (
        "It is read-only from now on" if closing.read_only
        else f"It becomes read-only on {day(closing.read_only_from)}"
    )
    keep = (
        "To keep it, ask an owner to call off the deletion of their account." if closing.read_only
        else f"To keep it, ask an owner to hand it over to somebody else before {day(closing.read_only_from)}."
    )
    return (
        f'The workspace "{mailer.one_line(name)}" on IPMaze is going to be deleted, because none of its\n'
        "owners stays. Its other admins don't keep it.\n\n"
        f"{read_only}, and it is deleted for good on {day(closing.delete_after)}.\n"
        f"{keep}\n\n"
        "Until then you can download everything in it: open the workspace, then use\n"
        "Export in the notice at the top of the page. It is also in the workspace menu,\n"
        f"under Manage tenant > Backup.\n{mailer.public_base_url()}\n"
    )


def tell_members(
    background: BackgroundTasks, session: Session, user_id: UUID, tenant_ids: list[UUID]
) -> None:
    """An email to the other members of those of `tenant_ids` that are closing
    now, sent once the request has committed. Over the mail limit it is left
    out: the app says it as well, and the deletion doesn't depend on it."""
    if not mailer.configured():
        return
    for tenant_id, closing in account_schedule.closing_workspaces(session, tenant_ids).items():
        name = session.get(Tenant, tenant_id).name
        for member in session.exec(
            select(User)
            .join(TenantMembership, TenantMembership.user_id == User.id)
            .where(TenantMembership.tenant_id == tenant_id, User.id != user_id, current())
        ):
            if not _has_proven_address(member):
                continue
            if not rate_limit.mail_allowed("closing", member.email):
                log.warning(
                    "Closing notice not sent to user_id=%s: over the mail limit", member.id
                )
                continue
            background.add_task(
                mailer.send, member.email, f'The workspace "{name}" is going to be deleted',
                _closing_text(name, closing),
            )


def delete_user(session: Session, user: User, fates: list[WorkspaceFate]) -> None:
    """Delete the account, its Personal workspace and the shared ones in
    `fates` that nobody else owns; one whose other owners are all scheduled
    goes with the last of them. What it made in the others stays
    there (#443). The caller holds them all (`hold_account`), and commits."""
    for fate in fates:
        if fate.goes_now:
            hold_wifi_links(session, tenant_id=fate.tenant.id)
            session.delete(fate.tenant)
    session.flush()
    hold_wifi_links(session, user_id=user.id)
    # A workspace row keeps its creator's `user_id`, and that foreign key
    # cascades: it is what removes the Personal rows below. Detach the
    # workspace ones first: they belong to the workspace, and other members'
    # rows may hang under them. NULL is what a service token's rows carry.
    for model in OWNED_MODELS:
        session.exec(
            sql_update(model)
            .where(model.user_id == user.id, model.tenant_id.is_not(None))
            .values(user_id=None)
        )
    session.delete(user)


# ---------------------------------------------------------------------
# The job: the accounts whose wait is over
# ---------------------------------------------------------------------

def delete_account(session: Session, user_id: UUID) -> bool:
    """Delete an account whose day has passed, as it is once held. False when
    there is nothing to delete, because it was cancelled or is gone already,
    or when its workspaces changed while this waited for them: the next run
    takes it. The caller commits."""
    held = _hold(session, user_id)
    user = session.get(User, user_id, populate_existing=True)
    if (
        user is None
        or user.delete_after is None
        or user.delete_after > datetime.now(timezone.utc)
        or owned_by(session, user_id) != held
    ):
        return False
    fates = workspaces_of(session, user_id)
    record_audit(
        session, category="security", action="user.delete", actor_user_id=user_id,
        actor_label=user.username,
        metadata={"workspaces": named([fate for fate in fates if fate.goes_now])},
    )
    delete_user(session, user, fates)
    return True


def delete_due_accounts() -> int:
    """Delete every account whose day has passed, each in its own transaction:
    one that fails is logged, stays for the next run and stops nobody else.
    Two processes doing it at once is fine, the second finds nobody."""
    with Session(engine) as session:
        due = session.exec(
            select(User.id)
            .where(User.delete_after <= datetime.now(timezone.utc))
            .order_by(User.delete_after, User.id)
        ).all()
    deleted = 0
    for user_id in due:
        try:
            with Session(engine) as session:
                if not delete_account(session, user_id):
                    continue
                session.commit()
        except Exception as exc:  # noqa: BLE001 — the others still go
            log_failure(log, exc, f"Could not delete the account of user_id={user_id}")
            continue
        deleted += 1
        log.info("Account deleted at the end of its wait: user_id=%s", user_id)
    return deleted


def name_missing_owners() -> int:
    """In a tenant that has admins and no owner, the admins become owners
    (#738). Only the version before leaves one, during a rolling update: it
    creates tenants without the mark, and lets the last owner go while another
    admin stays. Each in its own transaction; nothing is ever deleted here,
    and a tenant without an admin is left as it is."""
    with Session(engine) as session:
        found = session.exec(
            select(TenantMembership.tenant_id).distinct()
            .where(TenantMembership.role == ROLE_ADMIN, nobody_owning())
        ).all()
    named_in = 0
    for tenant_id in found:
        try:
            with Session(engine) as session:
                lock_row(session, Tenant, tenant_id, key_share=True)
                if not name_owners(session, [tenant_id]):
                    continue
                session.commit()
        except Exception as exc:  # noqa: BLE001 — the others still get theirs
            log_failure(log, exc, f"Could not name the owners of tenant_id={tenant_id}")
            continue
        named_in += 1
        log.info("The admins of a tenant without an owner are its owners now: tenant_id=%s", tenant_id)
    return named_in


async def run_job(stop: asyncio.Event) -> None:
    """`remove_ended_members`, `name_missing_owners`, then
    `delete_due_accounts`, now and every `JOB_INTERVAL`, until `stop`. With no
    wait set too: somebody may be scheduled from before, or have chosen a day."""
    while not stop.is_set():
        try:
            await asyncio.to_thread(remove_ended_members)
        except Exception as exc:  # noqa: BLE001 — nothing depends on it
            log_failure(log, exc, "Could not look for the accesses that ended")
        try:
            await asyncio.to_thread(name_missing_owners)
        except Exception as exc:  # noqa: BLE001 — nobody's deletion waits for it
            log_failure(log, exc, "Could not look for the tenants without an owner")
        try:
            await asyncio.to_thread(delete_due_accounts)
        except Exception as exc:  # noqa: BLE001 — the database is away: next time
            log_failure(log, exc, "Could not look for the accounts to delete")
        with suppress(asyncio.TimeoutError):
            await asyncio.wait_for(stop.wait(), JOB_INTERVAL.total_seconds())
