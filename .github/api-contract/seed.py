"""Create the run's account, fill its workspace with the demo, print a
read-write API token. Usage: seed.py <base url> <demo json>."""

import json
import sys

import httpx

base, demo = sys.argv[1], sys.argv[2]
password = "contract run passphrase"
c = httpx.Client(base_url=base, timeout=60)
assert c.post("/api/register", json={"username": "contract", "password": password}).status_code == 200
assert c.post("/api/login", json={"username": "contract", "password": password}).status_code == 200
with open(demo, encoding="utf-8") as fh:
    r = c.post("/api/import", json=json.load(fh))
assert r.status_code == 200, r.text
r = c.post("/api/users/me/api-tokens", json={"name": "contract", "scope": "read-write"})
assert r.status_code == 201, r.text
print(r.json()["token"])
