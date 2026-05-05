from fastapi import APIRouter, HTTPException, Depends
from sqlmodel import Session, select

from models import Label, LabelCreate, LabelRead, LabelUpdate, Host
from dependencies import get_session, verify_jwt

router = APIRouter(dependencies=[Depends(verify_jwt)])


@router.post("/api/labels", response_model=LabelRead, tags=["labels"])
def create_label(
    label: LabelCreate,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    db_label = Label(**label.model_dump(), user_id=user_data["user_id"])
    session.add(db_label)
    session.commit()
    session.refresh(db_label)
    return db_label


@router.put("/api/labels/{label_id}", response_model=LabelRead, tags=["labels"])
def update_label(
    label_id: int,
    label: LabelUpdate,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    label_db = session.get(Label, label_id)
    if not label_db:
        raise HTTPException(status_code=404, detail="Label not found")
    if label_db.user_id != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Forbidden")

    for key, value in label.model_dump(exclude_unset=True).items():
        setattr(label_db, key, value)

    session.add(label_db)
    session.commit()
    session.refresh(label_db)
    return label_db


@router.get("/api/labels", response_model=list[LabelRead], tags=["labels"])
def read_labels(
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    statement = select(Label).where(Label.user_id == user_data["user_id"])
    return session.exec(statement).all()


@router.get("/api/labels/{label_id}", response_model=LabelRead, tags=["labels"])
def read_label(
    label_id: int,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    label_db = session.get(Label, label_id)
    if not label_db:
        raise HTTPException(status_code=404, detail="Label not found")
    if label_db.user_id != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Forbidden")
    return label_db


@router.delete("/api/labels/{label_id}", tags=["labels"])
def delete_label(
    label_id: int,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    label_db = session.get(Label, label_id)
    if not label_db:
        raise HTTPException(status_code=404, detail="Label not found")
    if label_db.user_id != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Forbidden")

    # Block-on-conflict: Label is a reusable resource. Refuse the delete
    # if any Host still references it.
    referencing_count = len(
        session.exec(select(Host).where(Host.label_id == label_id)).all()
    )
    if referencing_count:
        raise HTTPException(
            status_code=409,
            detail=(
                f"Cannot delete Label: it is used by {referencing_count} host(s). "
                f"Reassign or delete them first."
            ),
        )

    session.delete(label_db)
    session.commit()
    return {"message": "Label deleted"}
