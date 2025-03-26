from fastapi import APIRouter, HTTPException, Depends
from sqlmodel import select, Session
from models import Label
from dependencies import get_session, verify_jwt

# Define a router for label-related endpoints, with JWT verification as a dependency
router = APIRouter(dependencies=[Depends(verify_jwt)])

# Endpoint to create a new label
@router.post("/api/labels", response_model=Label, tags=["labels"])
def create_label(label: Label, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Label: 
    # Assign the user ID from the JWT to the label
    label.user_id = user_data['user_id']
    
    # Add the label to the database and commit the transaction
    session.add(label)
    session.commit()
    session.refresh(label)
    return label

# Endpoint to update an existing label
@router.put("/api/labels/{label_id}", response_model=Label, tags=["labels"])
def update_label(label_id: int, label: Label, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Label:
    # Fetch the label from the database
    label_db = session.get(Label, label_id)
    if not label_db:
        raise HTTPException(status_code=404, detail="Label not found")
    
    # Ensure the label belongs to the authenticated user
    if label_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    
    # Update only the fields provided in the request
    label_data = label.dict(exclude_unset=True)
    if "id" in label_data:
        label_data.pop("id") 
    for key, value in label_data.items():
        setattr(label_db, key, value)
    
    # Save changes to the database
    session.add(label_db)
    session.commit()
    session.refresh(label_db)
    return label_db

# Endpoint to retrieve all labels for the authenticated user
@router.get("/api/labels", tags=["labels"])
def read_labels(session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> list[Label]:
    # Query labels belonging to the authenticated user
    statement = select(Label).where(Label.user_id == user_data['user_id'])
    labels_db = session.exec(statement).all()
    return labels_db

# Endpoint to retrieve a specific label by its ID
@router.get("/api/labels/{label_id}", tags=["labels"])
def read_label(label_id: int, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Label:
    # Fetch the label from the database
    label_db = session.get(Label, label_id)
    if not label_db:
        raise HTTPException(status_code=404, detail="Label not found")
    
    # Ensure the label belongs to the authenticated user
    if label_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    return label_db

# Endpoint to delete a specific label by its ID
@router.delete("/api/labels/{label_id}", tags=["labels"])
def delete_label(label_id: int, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> dict:
    # Fetch the label from the database
    label_db = session.get(Label, label_id)
    if not label_db:
        raise HTTPException(status_code=404, detail="Label not found")
    
    # Ensure the label belongs to the authenticated user
    if label_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    
    # Delete the label from the database
    session.delete(label_db)
    session.commit()
    return {"message": "Label deleted"}