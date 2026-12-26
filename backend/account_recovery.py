"""What whoever runs the installation does for a user who lost their way to
sign in (#665):

    python -m account_recovery disable-mfa <username> [--yes]
    python -m account_recovery remove-passkeys <username> [--yes]

Commands only, never an API route: nobody who administers a workspace may do
this to an account. Neither touches the password or the API tokens. They work
while the server runs: what decides the change is read again with the user's
row held, after the question.
"""

import argparse
import sys
from datetime import datetime
from typing import Optional

from sqlmodel import Session, select

from audit import record_audit
from db_lock import hold_and_refresh
from dependencies import engine
from identity_proof import drop_recovery_codes_if_unused, turn_totp_off
from models import User, UserPasskey

_COMMAND = "python -m account_recovery"


class Refused(Exception):
    """Why nothing was changed."""


def _account(session: Session, username: str) -> User:
    user = session.exec(select(User).where(User.username == username)).first()
    if user is None:
        raise Refused(f"No account has the username {username}: check how it is written, capitals included.")
    if not user.password_hash:
        raise Refused(f"{username} signs in with single sign-on: its two-factor is the provider's.")
    return user


def _passkeys(session: Session, user: User) -> list[UserPasskey]:
    return list(session.exec(
        select(UserPasskey).where(UserPasskey.user_id == user.id).order_by(UserPasskey.created_at)
    ).all())


def _check(command: str, user: User, passkeys: list[UserPasskey]) -> None:
    if command == "disable-mfa":
        if not user.mfa_enabled:
            raise Refused(f"Two-factor is not on for {user.username}.")
    elif not passkeys:
        raise Refused(f"{user.username} has no passkey.")
    elif user.mfa_enabled:
        raise Refused(
            f"Two-factor is on for {user.username}: with the authenticator app they can remove a "
            f"passkey in Settings. If they lost it too, first run: {_COMMAND} disable-mfa {user.username}"
        )


def _when(moment: Optional[datetime]) -> str:
    return f"{moment:%Y-%m-%d %H:%M} UTC" if moment else "never"


def _show(user: User, passkeys: list[UserPasskey]) -> None:
    print(f"Account:       {user.username}")
    print(f"Last sign-in:  {_when(user.last_login_at)}")
    print(f"Two-factor:    {f'on, since {_when(user.mfa_enabled_at)}' if user.mfa_enabled else 'off'}")
    print(f"Passkeys:      {len(passkeys) or 'none'}")
    for passkey in passkeys:
        print(f"  - {passkey.name}, added {_when(passkey.created_at)}, last used {_when(passkey.last_used_at)}")


def _confirmed(command: str) -> bool:
    what = (
        "This turns two-factor off" if command == "disable-mfa"
        else "This removes every passkey of the account and its recovery codes"
    )
    print(
        f"\n{what}, and signs the account out everywhere. The password alone then signs in: "
        "make sure that who asked is the owner."
    )
    try:
        return input("Go on? [y/N] ").strip().lower() in ("y", "yes")
    except EOFError:
        raise Refused("There is no terminal to ask on: add --yes.") from None


def _disable_mfa(session: Session, user: User, passkeys: list[UserPasskey]) -> str:
    turn_totp_off(session, user)
    _record(session, user, "auth.mfa.reset_by_operator")
    done = f"Two-factor is off for {user.username}."
    if passkeys:
        done += (
            " The passkeys and the recovery codes are still there. If the user has none of them left, "
            f"or doesn't recognise a passkey, run: {_COMMAND} remove-passkeys {user.username}"
        )
    return done


def _remove_passkeys(session: Session, user: User, passkeys: list[UserPasskey]) -> str:
    for passkey in passkeys:
        session.delete(passkey)
    drop_recovery_codes_if_unused(session, user)
    _record(session, user, "auth.passkey.reset_by_operator", {"names": [p.name for p in passkeys]})
    return f"Removed {len(passkeys)} passkey(s) of {user.username}, and the recovery codes."


def _record(session: Session, user: User, action: str, metadata: Optional[dict] = None) -> None:
    record_audit(
        session, category="security", action=action, actor_label="command line",
        target_type="user", target_id=str(user.id), target_label=user.username, metadata=metadata,
    )


_COMMANDS = {"disable-mfa": _disable_mfa, "remove-passkeys": _remove_passkeys}


def _run(command: str, username: str, yes: bool) -> str:
    # Two transactions: the question can stay open for minutes.
    with Session(engine) as session:
        user = _account(session, username)
        passkeys = _passkeys(session, user)
        _check(command, user, passkeys)
        _show(user, passkeys)
    if not yes and not _confirmed(command):
        raise Refused("Not confirmed.")
    with Session(engine) as session:
        user = _account(session, username)
        hold_and_refresh(session, user)
        passkeys = _passkeys(session, user)
        _check(command, user, passkeys)
        done = _COMMANDS[command](session, user, passkeys)
        user.session_version += 1
        session.add(user)
        session.commit()
    return done


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog=_COMMAND, description="For a user who can't sign in any more.")
    commands = parser.add_subparsers(dest="command", required=True)
    for name, does in (
        ("disable-mfa", "turn two-factor off; the passkeys stay"),
        ("remove-passkeys", "remove every passkey and the recovery codes"),
    ):
        command = commands.add_parser(name, help=does, description=does)
        command.add_argument("username", help="as it is written, capitals included")
        command.add_argument("--yes", action="store_true", help="don't ask for confirmation")
    args = parser.parse_args(argv)
    try:
        print(_run(args.command, args.username, args.yes))
    except Refused as why:
        print(f"{why} Nothing was changed.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
