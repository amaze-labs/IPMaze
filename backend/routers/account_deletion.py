"""Deleting your own account (#681). The rules are in `account_deletion.py`."""

from fastapi import APIRouter, BackgroundTasks, Depends, Request, Response
from sqlmodel import Session

from account_deletion import required_steps, take_step, workspaces_of
from api_errors import api_error
from dependencies import get_session, require_browser_session, verify_jwt
from models import (
    AccountDeletionPreview,
    AccountDeletionProgress,
    AccountDeletionStep,
    AccountDeletionWorkspace,
    User,
)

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
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """What deleting the caller's account would take with it, and the
    confirmations it asks for, in order. A shared workspace goes with the
    account when nobody else is an admin of it. Browser session only."""
    user = _caller(request, session, user_data)
    return AccountDeletionPreview(
        workspaces=[
            AccountDeletionWorkspace(
                id=fate.tenant.id,
                name=fate.tenant.name,
                outcome="deleted" if fate.deleted else "kept",
                other_members=fate.other_members,
            )
            for fate in workspaces_of(session, user.id)
        ],
        steps=required_steps(session, user),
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
