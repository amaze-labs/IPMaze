from fastapi import FastAPI  # Import FastAPI framework for building APIs
from routers import hosts, interfaces, labels, networks, sites, users, wifis  # Import routers for different API endpoints
from dependencies import create_db_and_tables  # Import function to initialize the database

# Create an instance of the FastAPI application
app = FastAPI()

# Include routers for different API modules
app.include_router(hosts.router)  # Hosts-related endpoints
app.include_router(interfaces.router)  # Interfaces-related endpoints
app.include_router(labels.router)  # Labels-related endpoints
app.include_router(networks.router)  # Networks-related endpoints
app.include_router(sites.router)  # Sites-related endpoints
app.include_router(users.router)  # Users-related endpoints
app.include_router(wifis.router)  # WiFi-related endpoints

# Define a startup event to initialize the database
@app.on_event("startup")
def on_startup():
    create_db_and_tables()  # Create database tables if they don't exist

