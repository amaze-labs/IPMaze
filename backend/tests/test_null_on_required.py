"""An explicit null on a required field is the caller's mistake (#478): a
422 `field_not_nullable` naming the field, before anything reaches the
database — never the 409 `integrity_violation` the NOT NULL column used to
answer at commit. Omitting the field keeps the stored value."""

import inspect
import typing

import pytest
from pydantic import BaseModel
from sqlmodel import SQLModel

import models

# An update model whose table isn't named after it.
_TABLE_OF = {"ApplianceUpdate": models.NetworkAppliance}

# Fields whose route gives null a meaning of its own, so it isn't refused.
_NULL_MEANS_LEAVE_IT = {
    # `routers/users.py`: null leaves the preference (test_hide_personal.py).
    ("UserUpdate", "hide_personal_workspace"),
}


def _tables() -> dict[str, type[SQLModel]]:
    return {
        cls.__name__: cls
        for cls in vars(models).values()
        if inspect.isclass(cls)
        and issubclass(cls, SQLModel)
        and getattr(cls, "__table__", None) is not None
    }


def _update_models() -> list[type[BaseModel]]:
    return [
        cls
        for name, cls in vars(models).items()
        if inspect.isclass(cls) and issubclass(cls, BaseModel) and name.endswith("Update")
    ]


def _nullable_on_not_null_column(cls: type[BaseModel], tables) -> set[str]:
    table = _TABLE_OF.get(cls.__name__) or tables.get(cls.__name__.removesuffix("Update"))
    if table is None:
        return set()
    columns = table.__table__.columns
    return {
        field
        for field, info in cls.model_fields.items()
        if type(None) in typing.get_args(info.annotation)
        and field in columns
        and not columns[field].nullable
        and (cls.__name__, field) not in _NULL_MEANS_LEAVE_IT
    }


@pytest.mark.parametrize("cls", _update_models(), ids=lambda c: c.__name__)
def test_every_required_column_refuses_null(cls):
    """Derived from the tables, so a new required field can't be forgotten:
    a field that accepts null in the update but not in the column goes in
    the model's NOT_NULL (or the route gives null a meaning of its own —
    then exempt it here, with its reason)."""
    expected = _nullable_on_not_null_column(cls, _tables())
    if not expected:
        return
    assert issubclass(cls, models.RefusesNull), cls.__name__
    assert cls.NOT_NULL == expected
    assert cls.NOT_NULL <= set(cls.model_fields)


def _refused(r, field: str) -> None:
    assert r.status_code == 422, r.text
    entry = r.json()["detail"][0]
    assert entry["type"] == "field_not_nullable"
    assert entry["loc"][-1] == field
    assert entry["ctx"] == {"field": field}


def test_tenant_name_null_is_a_422(user_client):
    tenant = user_client.post("/api/tenants", json={"name": "acme"}).json()
    r = user_client.put(f"/api/tenants/{tenant['id']}", json={"name": None})
    _refused(r, "name")
    # Nothing was written, and the omitted field keeps its value.
    r = user_client.put(f"/api/tenants/{tenant['id']}", json={"description": "lab"})
    assert r.status_code == 200, r.text
    assert (r.json()["name"], r.json()["description"]) == ("acme", "lab")


def test_site_null_on_required_is_a_422_and_color_still_means_leave_it(api):
    site = api.site("site-a")
    for field in ("name", "latitude", "longitude", "speedtest_expected"):
        _refused(api.c.put(f"/api/sites/{site['id']}", json={field: None}), field)
    r = api.c.put(f"/api/sites/{site['id']}", json={"color": None, "description": None})
    assert r.status_code == 200, r.text
    assert r.json()["name"] == "site-a"


def test_vip_and_network_null_on_required_is_a_422(api):
    site = api.site("site-a")
    net = api.network(site["id"], "10.20.0.0/24")
    _refused(api.c.put(f"/api/networks/{net['id']}", json={"subnet": None}), "subnet")
    vip = api.c.post(
        "/api/vips", json={"hostname": "vip-a", "ip": "10.20.0.10", "network_id": net["id"]}
    )
    assert vip.status_code == 201, vip.text
    _refused(api.c.put(f"/api/vips/{vip.json()['id']}", json={"ip": None}), "ip")
