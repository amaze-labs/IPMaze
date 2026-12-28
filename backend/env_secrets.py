"""Secrets from the environment, or from a file it names (#696).

`docker inspect` and the Docker API show a container's variables. So each
variable in `SECRET_VARIABLES` can be replaced by the same name plus `_FILE`:
the path of a file that holds the value, such as a Docker secret under
/run/secrets. A closed list, not a rule for every variable: DATABASE_FILE is
the SQLite database, not the file of a secret.

No message here carries a value, nor the path: somebody who puts the secret
itself in the `_FILE` variable would find it in the log.
"""

from __future__ import annotations

import os

SECRET_VARIABLES = (
    "SECRET_KEY",
    "SESSION_SIGNING_PRIVATE_KEY",
    "MFA_ENCRYPTION_KEYS",
    "DATABASE_URL",
    "SMTP_USERNAME",
    "SMTP_PASSWORD",
    "OIDC_CLIENT_SECRET",
)


def env_secret(name: str) -> str:
    """The value of `name`, from its variable or its file; "" when neither is
    set. A blank variable is not set: that is how a `.env` leaves it."""
    if name not in SECRET_VARIABLES:
        raise KeyError(f"{name} is not in SECRET_VARIABLES")
    value = os.getenv(name, "")
    path = os.getenv(f"{name}_FILE", "").strip()
    if not path:
        return value
    if value.strip():
        raise RuntimeError(f"{name} and {name}_FILE are both set: keep only one of them")
    try:
        with open(path, encoding="utf-8") as file:
            # An editor or `openssl … > file` ends the file with a line break.
            value = file.read().rstrip("\r\n")
    except OSError as error:
        raise RuntimeError(
            f"The file named by {name}_FILE can't be read: {error.strerror}. "
            f"It must be readable by the user the app runs as (uid {os.getuid()})"
        ) from None
    except UnicodeDecodeError:
        raise RuntimeError(f"The file named by {name}_FILE is not UTF-8 text") from None
    if not value.strip():
        # Never "not set": MFA_ENCRYPTION_KEYS would mean clear text.
        raise RuntimeError(f"The file named by {name}_FILE is empty")
    return value


def check_secret_files() -> None:
    """Stop the start on a file that can't be used, also for a secret that is
    only read later, like the SMTP password."""
    for name in SECRET_VARIABLES:
        env_secret(name)
