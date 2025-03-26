from fastapi import APIRouter, HTTPException, Depends
from sqlmodel import select, Session
from models import Label
from dependencies import get_session, verify_jwt

router = APIRouter(dependencies=[Depends(verify_jwt)])

@router.post("/api/labels", response_model=Label, tags=["labels"])
def create_label(label: Label, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Label: 
    label.user_id = user_data['user_id']
    session.add(label)
    session.commit()
    session.refresh(label)
    return label

@router.put("/api/labels/{label_id}", response_model=Label, tags=["labels"])
def update_label(label_id: int, label: Label, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Label:
    label_db = session.get(Label, label_id)
    if not label_db:
        raise HTTPException(status_code=404, detail="Label not found")
    if label_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    label_data = label.dict(exclude_unset=True)
    if "id" in label_data:
        label_data.pop("id")
    for key, value in label_data.items():
        setattr(label_db, key, value)
    session.add(label_db)
    session.commit()
    session.refresh(label_db)
    return label_db

@router.get("/api/labels", tags=["labels"])
def read_labels(session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> list[Label]:
    statement = select(Label).where(Label.user_id == user_data['user_id'])
    labels_db = session.exec(statement).all()
    return labels_db

@router.get("/api/labels/{label_id}", tags=["labels"])
def read_label(label_id: int, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Label:
    label_db = session.get(Label, label_id)
    if not label_db:
        raise HTTPException(status_code=404, detail="Label not found")
    if label_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    return label_db

@router.delete("/api/labels/{label_id}", tags=["labels"])
def delete_label(label_id: int, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> dict:
    label_db = session.get(Label, label_id)
    if not label_db:
        raise HTTPException(status_code=404, detail="Label not found")
    if label_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    session.delete(label_db)
    session.commit()
    return {"message": "Label deleted"}