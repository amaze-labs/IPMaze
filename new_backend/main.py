from fastapi import FastAPI
from routers import sites
from dependencies import create_db_and_tables

app = FastAPI()

app.include_router(sites.router)

@app.on_event("startup")
def on_startup():
    create_db_and_tables()

