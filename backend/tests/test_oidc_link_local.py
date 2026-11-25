"""`OIDC_LINK_LOCAL_BY_USERNAME` is retired (#410).

It handed a provider identity the local account with the same username and
a matching email — but a local account's email is unverified, so whoever
registered first with someone else's address would have received that
person's SSO sign-in. Nothing in the OIDC router links accounts any more,
and the variable only earns a warning at startup.
"""

import subprocess
import sys
from pathlib import Path

from routers import auth_oidc

BACKEND = Path(__file__).resolve().parents[1]


def test_the_router_has_no_local_link_any_more():
    assert not hasattr(auth_oidc, "OIDC_LINK_LOCAL_BY_USERNAME")
    assert not hasattr(auth_oidc, "_may_link_local")
    source = Path(auth_oidc.__file__).read_text()
    # The only assignment of oidc_sub is the new account's own.
    assert source.count("oidc_sub=sub") == 1
    assert ".oidc_sub = sub" not in source


def test_setting_it_only_warns(tmp_path):
    import os

    env = {**os.environ, "OIDC_LINK_LOCAL_BY_USERNAME": "true", "DATABASE_FILE": str(tmp_path / "w.db")}
    out = subprocess.run(
        [sys.executable, "-c", "import main"],
        cwd=BACKEND, env=env, capture_output=True, text=True, check=True,
    )
    assert "OIDC_LINK_LOCAL_BY_USERNAME is retired and ignored" in out.stdout + out.stderr
