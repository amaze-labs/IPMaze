"""The workspace's documentation (#639): Markdown pages that link records.

A link holds the record's id (`page_links.py`), so nothing here changes when a
record is renamed or deleted, and a page never keeps one from being deleted.
"""

from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends
from sqlalchemy import func
from sqlmodel import Session, select

from api_errors import api_error
from db_lock import lock_row
from dependencies import RequestContext, get_context, get_session, require_write
from models import PAGES_TOTAL_MAX, Page, PageCreate, PageRead, PageUpdate, Tenant, User
from routers._scope import owner_fields, scope_list, scoped_get

router = APIRouter(dependencies=[Depends(get_context)])


def _read(page: Page, updated_by: Optional[str]) -> PageRead:
    return PageRead.model_validate(page, from_attributes=True, update={"updated_by": updated_by})


def _read_one(session: Session, page: Page) -> PageRead:
    author = session.get(User, page.updated_by_user_id) if page.updated_by_user_id else None
    return _read(page, author.username if author else None)


def _hold_pages(session: Session, ctx: RequestContext) -> None:
    """One save at a time in the workspace: each decides on the text that is
    there (the revision, the total)."""
    if ctx.tenant_id is not None:
        lock_row(session, Tenant, ctx.tenant_id, key_share=True)
    else:
        lock_row(session, User, ctx.user_id, key_share=True)


def _check_total(session: Session, ctx: RequestContext, added: int) -> None:
    total = session.exec(scope_list(select(func.coalesce(func.sum(func.length(Page.body)), 0)), Page, ctx)).one()
    if added > 0 and total + added > PAGES_TOTAL_MAX:
        raise api_error("pages_full", max=PAGES_TOTAL_MAX)


@router.get("/api/pages", response_model=list[PageRead], tags=["pages"])
def read_pages(
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Every page with its whole text, by title. Which pages mention a record
    is read off it: look for `ipmaze:<kind>/<id>`."""
    rows = session.exec(
        scope_list(select(Page, User.username).join(User, User.id == Page.updated_by_user_id, isouter=True), Page, ctx)
        .order_by(func.lower(Page.title), Page.id)
    ).all()
    return [_read(page, username) for page, username in rows]


@router.get("/api/pages/{page_id}", response_model=PageRead, tags=["pages"])
def read_page(
    page_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    return _read_one(session, scoped_get(session, Page, page_id, ctx, "page_not_found"))


@router.post("/api/pages", status_code=201, response_model=PageRead, tags=["pages"])
def create_page(
    page: PageCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    _hold_pages(session, ctx)
    _check_total(session, ctx, len(page.body))
    owner = owner_fields(ctx)
    row = Page(**page.model_dump(), tenant_id=ctx.tenant_id, **owner, updated_by_user_id=owner["user_id"])
    session.add(row)
    session.commit()
    session.refresh(row)
    return _read_one(session, row)


@router.put("/api/pages/{page_id}", response_model=PageRead, tags=["pages"])
def update_page(
    page_id: UUID,
    page: PageUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """`revision` is the one the change was made on. Another one in place is a
    409 `page_changed`, and nothing is written: read the page again."""
    require_write(ctx)
    _hold_pages(session, ctx)
    row = scoped_get(session, Page, page_id, ctx, "page_not_found")
    if row.revision != page.revision:
        raise api_error("page_changed")
    changed = {
        key: value for key, value in page.model_dump(exclude_unset=True, exclude={"revision"}).items()
        if getattr(row, key) != value
    }
    if changed:
        if "body" in changed:
            _check_total(session, ctx, len(changed["body"]) - len(row.body))
        for key, value in changed.items():
            setattr(row, key, value)
        row.revision += 1
        row.updated_by_user_id = owner_fields(ctx)["user_id"]
        session.add(row)
        session.commit()
        session.refresh(row)
    return _read_one(session, row)


@router.delete("/api/pages/{page_id}", tags=["pages"])
def delete_page(
    page_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """For good: no earlier version of a page is kept. Links to it stay in the
    other pages, as links to a deleted one."""
    require_write(ctx)
    session.delete(scoped_get(session, Page, page_id, ctx, "page_not_found"))
    session.commit()
    return {"message": "Page deleted"}
