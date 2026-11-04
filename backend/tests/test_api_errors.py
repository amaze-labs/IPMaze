"""Stable API error codes (#332): the registry, the response shape, and the
scans that keep every raised error inside it."""

import asyncio
import json
import re
from pathlib import Path

import pytest
from pydantic import BaseModel, ValidationError, field_validator

import api_errors
from api_errors import REGISTRY, ApiError, api_error, export_catalog, from_value_error, invalid, template_fields
from api_errors.__main__ import CATALOG, render

BACKEND = Path(__file__).resolve().parents[1]
SOURCES = sorted(
    p
    for p in BACKEND.rglob("*.py")
    if not {"tests", "api_errors", "alembic", ".venv"} & set(p.relative_to(BACKEND).parts)
)


def test_codes_are_snake_case_and_templates_format():
    for code, (status, template) in REGISTRY.items():
        assert re.fullmatch(r"[a-z][a-z0-9_]*", code), code
        assert status is None or 400 <= status <= 599, code
        template.format(**{f: "x" for f in template_fields(template)})


def test_the_spa_catalog_is_generated_from_the_registry():
    # Run `uv run python -m api_errors export` after changing a code.
    assert CATALOG.read_text(encoding="utf-8") == render()


def test_api_error_renders_the_english_and_carries_code_and_params():
    err = api_error("site_ref_not_found", site_id="s-1")
    assert isinstance(err, ApiError)
    assert (err.status_code, err.detail, err.code, err.params) == (404, "Site s-1 not found", "site_ref_not_found", {"site_id": "s-1"})


def test_the_response_is_detail_code_params_with_headers_kept():
    from main import api_error_handler

    res = asyncio.run(api_error_handler(None, api_error("rate_limited", headers={"Retry-After": "7"})))
    assert res.status_code == 429
    assert res.headers["retry-after"] == "7"
    assert json.loads(res.body) == {"detail": "Too many requests. Try again later.", "code": "rate_limited", "params": {}}


def test_a_dependency_error_reaches_the_client_with_its_code(client):
    r = client.get("/api/sites")
    assert r.status_code == 401
    assert r.json() == {"detail": "Not authenticated", "code": "not_authenticated", "params": {}}


def test_a_validator_error_is_a_422_entry_with_the_code_as_type():
    class M(BaseModel):
        x: str

        @field_validator("x")
        @classmethod
        def _v(cls, v):
            raise invalid("invalid_value", message="bad x")

    with pytest.raises(ValidationError) as e:
        M(x="a")
    entry = e.value.errors()[0]
    assert (entry["type"], entry["msg"], entry["ctx"]) == ("invalid_value", "bad x", {"message": "bad x"})


def test_a_caught_validator_error_keeps_its_code():
    kept = from_value_error(invalid("ip_used_by_vip", ip="10.0.0.1"))
    assert (kept.code, kept.status_code, kept.detail) == ("ip_used_by_vip", 409, "IP 10.0.0.1 is already used by a VIP in this network")
    plain = from_value_error(ValueError("some text"))
    assert (plain.code, plain.detail, plain.status_code) == ("invalid_value", "some text", 422)


def test_password_policy_keeps_its_body_and_names_each_rule(monkeypatch):
    import dependencies

    from dataclasses import replace

    monkeypatch.setattr(dependencies, "password_policy", replace(dependencies.password_policy, enabled=True, min_length=15))
    monkeypatch.setattr(dependencies, "is_password_pwned", lambda pw: True)
    with pytest.raises(ApiError) as e:
        dependencies.assert_password_compliant("short")
    assert e.value.status_code == 400
    assert e.value.detail == {
        "message": "Password does not meet the required policy",
        "errors": [
            "Password must be at least 15 characters long",
            "This password has appeared in a known data breach. Choose a different one.",
        ],
    }
    assert e.value.params == {
        "violations": [
            {"code": "password_too_short", "params": {"min_length": 15}},
            {"code": "password_breached", "params": {}},
        ]
    }


@pytest.mark.parametrize("path", SOURCES, ids=lambda p: str(p.relative_to(BACKEND)))
def test_no_error_is_raised_outside_the_registry(path):
    """Every error goes through `api_error` / `invalid`: no HTTPException
    built by hand, no plain ValueError in a validator, no not-found
    sentence handed to `scoped_get`."""
    src = path.read_text(encoding="utf-8")
    assert "HTTPException(" not in src, "build errors with api_errors.api_error()"
    assert not re.search(r"raise ValueError\(", src), "raise api_errors.invalid() from a validator"
    for literal in re.findall(r"""not_found=["']([^"']+)["']""", src):
        assert literal in REGISTRY, f"scoped_get not_found={literal!r} is not a registry code"


def test_every_area_module_is_registered():
    names = {p.stem for p in Path(api_errors.__file__).parent.glob("*.py")} - {"__init__", "__main__"}
    for name in names:
        assert getattr(api_errors, name).ERRORS is not None
