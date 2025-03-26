from fastapi import FastAPI
from routers import hosts, interfaces, labels, networks, sites, users, wifis
from dependencies import create_db_and_tables

app = FastAPI()

app.include_router(hosts.router)
app.include_router(interfaces.router)
app.include_router(labels.router)
app.include_router(networks.router)
app.include_router(sites.router)
app.include_router(users.router)
app.include_router(wifis.router)



@app.on_event("startup")
def on_startup():
    create_db_and_tables()

