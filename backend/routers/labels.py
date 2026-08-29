from uuid import UUID

from fastapi import APIRouter, HTTPException, Depends
from sqlmodel import Session, select

from models import Label, LabelCreate, LabelRead, LabelUpdate
from dependencies import get_session, get_context, require_write, RequestContext
from routers._scope import owner_fields, scope_list, scoped_get

router = APIRouter(dependencies=[Depends(get_context)])


@router.post("/api/labels", status_code=201, response_model=LabelRead, tags=["labels"])
def create_label(
    label: LabelCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    db_label = Label(
        **label.model_dump(), tenant_id=ctx.tenant_id, **owner_fields(ctx)
    )
    session.add(db_label)
    session.commit()
    session.refresh(db_label)
    return db_label


@router.put("/api/labels/{label_id}", response_model=LabelRead, tags=["labels"])
def update_label(
    label_id: UUID,
    label: LabelUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    label_db = scoped_get(session, Label, label_id, ctx, "Label not found")

    for key, value in label.model_dump(exclude_unset=True).items():
        setattr(label_db, key, value)

    session.add(label_db)
    session.commit()
    session.refresh(label_db)
    return label_db


@router.get("/api/labels", response_model=list[LabelRead], tags=["labels"])
def read_labels(
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    statement = scope_list(select(Label), Label, ctx)
    return session.exec(statement).all()


@router.get("/api/labels/{label_id}", response_model=LabelRead, tags=["labels"])
def read_label(
    label_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    return scoped_get(session, Label, label_id, ctx, "Label not found")


@router.delete("/api/labels/{label_id}", tags=["labels"])
def delete_label(
    label_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """DB-level FK action: any Host referencing this Label has its
    `label_id` reset to NULL. No 409 anymore."""
    require_write(ctx)
    label_db = scoped_get(session, Label, label_id, ctx, "Label not found")

    session.delete(label_db)
    session.commit()
    return {"message": "Label deleted"}
