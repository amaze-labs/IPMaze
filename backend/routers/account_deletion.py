"""Deleting your own account (#681). The rules are in `account_deletion.py`."""

from typing import Optional

from fastapi import APIRouter, BackgroundTasks, Body, Depends, Request, Response, status
from pydantic import AwareDatetime
from sqlmodel import Session

import account_schedule
from account_deletion import (
    WorkspaceFate,
    cancel,
    delete_user,
    deletion_dates,
    hold_account,
    missing_step,
    required_steps,
    schedule,
    scheduled_dates,
    take_step,
    tell_members,
    workspaces_of,
)
from api_errors import api_error
from audit import record_account_event
from dependencies import (
    clear_access_token_cookie,
    get_session,
    require_browser_session,
    verify_jwt,
    verify_jwt_suspended_too,
)
from identity_proof import hold_while_signed_in
from logging_config import get_logger
from models import (
    AccountDeletionPreview,
    AccountDeletionProgress,
    AccountDeletionRequest,
    AccountDeletionStep,
    AccountDeletionWorkspace,
    DeletionDates,
    User,
)
from openapi_contract import datetime_query

log = get_logger("users")

router = APIRouter()


def _caller(request: Request, session: Session, user_data: dict) -> User:
    require_browser_session(request, "account_delete_browser_only")
    user = session.get(User, user_data["user_id"])
    if user is None:
        raise api_error("user_not_found")
    return user


@router.get("/api/users/me/deletion", response_model=AccountDeletionPreview, tags=["users"])
def preview_account_deletion(
    request: Request,
    active_until: Optional[AwareDatetime] = datetime_query(
        "For an account that is needed until a known day, such as a handover: "
        "`if_until` says what the deletion would be with it."
    ),
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt_suspended_too),
):
    """What deleting the caller's account would take with it, when, and the
    confirmations it asks for, in order; and what is scheduled already. A
    shared workspace goes with the account when nobody else is an admin of it,
    or when the others are all going too: then with the last of them
    (`others_until`). Browser session only."""
    user = _caller(request, session, user_data)
    return AccountDeletionPreview(
        workspaces=[
            AccountDeletionWorkspace(
                id=fate.tenant.id,
                name=fate.tenant.name,
                outcome="deleted" if fate.deleted else "kept",
                other_members=fate.other_members,
                others_until=fate.others_until,
            )
            for fate in workspaces_of(session, user.id)
        ],
        steps=required_steps(session, user),
        grace_days=account_schedule.GRACE_DAYS,
        scheduled=scheduled_dates(user),
        if_now=deletion_dates(None),
        if_until=deletion_dates(active_until) if active_until is not None else None,
    )


@router.post(
    "/api/users/me/deletion/proof", response_model=AccountDeletionProgress, tags=["users"]
)
def prove_account_deletion(
    body: AccountDeletionStep,
    request: Request,
    response: Response,
    background: BackgroundTasks,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """One confirmation, in the order of `steps`, and the one that comes next.
    They count for this browser session, for 15 minutes from the last one.
    When the code by email is next it is sent; `send_email` sends another."""
    user = _caller(request, session, user_data)
    progress = take_step(request, response, background, session, user, body)
    session.commit()
    return progress


def _named(fates: list[WorkspaceFate]) -> list[dict]:
    return [{"id": str(fate.tenant.id), "name": fate.tenant.name} for fate in fates]


@router.delete(
    "/api/users/me",
    responses={202: {
        "model": DeletionDates,
        "description": "Scheduled: the account is deleted later, and can be kept until then.",
    }},
    tags=["users"],
)
def delete_me(
    request: Request,
    response: Response,
    background: BackgroundTasks,
    body: Optional[AccountDeletionRequest] = Body(default=None),
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Permanently delete the caller's account, their Personal workspace and
    the shared workspaces where nobody else is an admin; what they created in
    the others stays there. Every step of `GET /api/users/me/deletion` must be
    confirmed first, and `workspace_ids` must name exactly the workspaces it
    lists as `deleted`: a 409 means the list changed, read it again.

    200: it is gone. 202: the installation has a wait, or `active_until` was
    given, and it is scheduled for the dates in the answer;
    `DELETE /api/users/me/deletion` cancels it until then. Browser session
    only."""
    user = _caller(request, session, user_data)
    dates = deletion_dates(body.active_until if body else None)
    fates = hold_account(request, session, user)
    if step := missing_step(request, session, user):
        raise api_error("account_deletion_proof_required", step=step)
    going = [fate for fate in fates if fate.deleted]
    if {fate.tenant.id for fate in going} != set(body.workspace_ids if body else ()):
        raise api_error("account_deletion_changed")
    user_id = user.id
    if dates is not None:
        record_account_event(
            request, session, action="user.delete_scheduled", actor_user_id=user_id,
            actor_label=user.username,
            metadata={**dates.model_dump(mode="json"), "workspaces": _named(going)},
        )
        schedule(session, user, dates)
        session.flush()
        tell_members(background, session, user_id, [fate.tenant.id for fate in going])
        session.commit()
        log.info("Account deletion scheduled: user_id=%s", user_id)
        response.status_code = status.HTTP_202_ACCEPTED
        return dates
    # Recorded before the rows go: the event keeps the names, the workspaces'
    # too, since their own log goes with them.
    record_account_event(
        request, session, action="user.delete", actor_user_id=user_id, actor_label=user.username,
        metadata={"workspaces": _named([fate for fate in going if fate.goes_now])},
    )
    # One of these goes later, with an admin who is going already.
    left = [fate.tenant.id for fate in going if not fate.goes_now]
    delete_user(session, user, fates)
    session.flush()
    tell_members(background, session, user_id, left)
    session.commit()
    clear_access_token_cookie(response)
    log.info("Account deleted: user_id=%s", user_id)
    return {"detail": "Account deleted"}


@router.delete("/api/users/me/deletion", tags=["users"])
def cancel_account_deletion(
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt_suspended_too),
):
    """Keep the account: its scheduled deletion is cancelled, and everything is
    as it was before, the workspaces too. Nothing to confirm; with nothing
    scheduled it changes nothing. Browser session only."""
    user = _caller(request, session, user_data)
    hold_while_signed_in(request, session, user)
    if cancel(session, user):
        record_account_event(
            request, session, action="user.delete_cancelled", actor_user_id=user.id,
            actor_label=user.username,
        )
        session.commit()
        log.info("Account deletion cancelled: user_id=%s", user_data["user_id"])
    return {"detail": "The account stays"}
