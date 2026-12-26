"""Deleting your own account (#681). The rules are in `account_deletion.py`."""

from typing import Optional

from fastapi import APIRouter, BackgroundTasks, Body, Depends, Request, Response
from sqlmodel import Session

from account_deletion import (
    delete_user,
    hold_account,
    missing_step,
    required_steps,
    take_step,
    workspaces_of,
)
from api_errors import api_error
from audit import record_account_event
from dependencies import (
    clear_access_token_cookie,
    get_session,
    require_browser_session,
    verify_jwt,
)
from logging_config import get_logger
from models import (
    AccountDeletionPreview,
    AccountDeletionProgress,
    AccountDeletionRequest,
    AccountDeletionStep,
    AccountDeletionWorkspace,
    User,
)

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


@router.delete("/api/users/me", tags=["users"])
def delete_me(
    request: Request,
    response: Response,
    body: Optional[AccountDeletionRequest] = Body(default=None),
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Permanently delete the caller's account, their Personal workspace and
    the shared workspaces where nobody else is an admin; what they created in
    the others stays there. Every step of `GET /api/users/me/deletion` must be
    confirmed first, and `workspace_ids` must name exactly the workspaces it
    lists as `deleted`: a 409 means the list changed, read it again. Browser
    session only."""
    user = _caller(request, session, user_data)
    fates = hold_account(request, session, user)
    if step := missing_step(request, session, user):
        raise api_error("account_deletion_proof_required", step=step)
    going = [fate.tenant for fate in fates if fate.deleted]
    if {tenant.id for tenant in going} != set(body.workspace_ids if body else ()):
        raise api_error("account_deletion_changed")
    user_id = user.id
    # Recorded before the rows go: the event keeps the names, the workspaces'
    # too, since their own log goes with them.
    record_account_event(
        request, session, action="user.delete", actor_user_id=user_id, actor_label=user.username,
        metadata={"workspaces": [{"id": str(t.id), "name": t.name} for t in going]},
    )
    delete_user(session, user, fates)
    session.commit()
    clear_access_token_cookie(response)
    log.info("Account deleted: user_id=%s", user_id)
    return {"detail": "Account deleted"}
