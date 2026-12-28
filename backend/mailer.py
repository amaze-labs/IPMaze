"""Outbound email — plain SMTP, off unless ``SMTP_HOST`` is set.

IPMaze mails links (password reset, invitation, email confirmation) and notices
without one (a passkey added or removed). Settings
are read on every call so a test can flip them and so a container restart is
all a config change needs:

``SMTP_HOST``, ``SMTP_PORT`` (587), ``SMTP_USERNAME`` / ``SMTP_PASSWORD``
(optional, or from a file: ``env_secrets``), ``SMTP_STARTTLS`` (true — STARTTLS on a plain connection),
``SMTP_SSL`` (false — implicit TLS, e.g. port 465), ``SMTP_FROM``.

A link in an email is built from ``PUBLIC_BASE_URL``
only — never from the request (#336): the request's ``Host`` is the
caller's to choose, and a reset link pointing at the caller's host hands
them the token. So email is on only when ``SMTP_HOST`` AND a valid
``PUBLIC_BASE_URL`` are set; with SMTP alone it stays off and the startup
log says why (``misconfiguration``).

``send`` never raises: it runs in a background task after the response has
gone out, so a failure is logged, not surfaced (surfacing it would also tell
a caller that an email was attempted, i.e. that the account exists).
"""

from __future__ import annotations

import os
import smtplib
import ssl
from email.message import EmailMessage
from urllib.parse import urlsplit

from env_secrets import env_secret
from logging_config import get_logger

log = get_logger("mailer")


def _smtp_host() -> str:
    return os.getenv("SMTP_HOST", "").strip()


def _base_url_setting() -> str:
    return os.getenv("PUBLIC_BASE_URL", "").strip().rstrip("/")


def _base_url_problem(value: str) -> str | None:
    """What is wrong with a ``PUBLIC_BASE_URL``, or None when it can be used.
    Goes to the log, so it never quotes the value: that may hold a password."""
    try:
        parts = urlsplit(value)
    except ValueError:
        return "is not an absolute http(s):// URL"
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return "is not an absolute http(s):// URL"
    if parts.query or parts.fragment:
        return "has a query or a fragment"
    if parts.username or parts.password:
        # credentials would end up in every emailed link
        return "contains a username or a password"
    try:
        port = parts.port
    except ValueError:
        # non-numeric or out-of-range port; urlsplit only raises on access
        return "has an invalid port (it must be a number from 1 to 65535)"
    if port == 0:
        return "has an invalid port (it must be a number from 1 to 65535)"
    return None


def public_base_url() -> str | None:
    """Where the SPA lives, for the links in emails: ``PUBLIC_BASE_URL``
    without its trailing slash, or None when it is unset or not an absolute
    ``http(s)://`` URL."""
    value = _base_url_setting()
    return value if _base_url_problem(value) is None else None


def configured() -> bool:
    """Email is on: somewhere to send it from and a trusted address for the
    links in it."""
    return bool(_smtp_host()) and public_base_url() is not None


def misconfiguration() -> str | None:
    """What to fix in the settings above, for the startup log. A
    ``PUBLIC_BASE_URL`` that can't be used is worth a line without
    ``SMTP_HOST`` too: passkeys need it as well (``passkeys.relying_party``)."""
    value = _base_url_setting()
    if value:
        problem = _base_url_problem(value)
        return problem and (
            f"PUBLIC_BASE_URL {problem}. Emailed links (password recovery) and "
            "passkeys are off until you fix it: it should look like "
            "https://ipmaze.example.com"
        )
    if not _smtp_host():
        return None
    return (
        "SMTP_HOST is set but PUBLIC_BASE_URL is not; emailed links (password "
        "recovery) stay off until PUBLIC_BASE_URL names the public address of "
        "the app (e.g. https://ipmaze.example.com)."
    )


def settings() -> dict:
    host = _smtp_host()
    return {
        "host": host,
        "port": int(os.getenv("SMTP_PORT", "587") or 587),
        "username": env_secret("SMTP_USERNAME").strip() or None,
        "password": env_secret("SMTP_PASSWORD") or None,
        "starttls": os.getenv("SMTP_STARTTLS", "true").lower() == "true",
        "ssl": os.getenv("SMTP_SSL", "false").lower() == "true",
        "from": os.getenv("SMTP_FROM", "").strip() or f"IPMaze <noreply@{host or 'localhost'}>",
    }


def one_line(text: str) -> str:
    """A name somebody chose, as it goes into an email: a line break in it is
    refused in a subject (the email is never sent), and in the text it would
    pass for a line of ours."""
    return " ".join(text.split())


def build(to: str, subject: str, text: str) -> EmailMessage:
    message = EmailMessage()
    message["From"] = settings()["from"]
    message["To"] = to
    message["Subject"] = subject
    message.set_content(text)
    return message


def deliver(message: EmailMessage) -> None:
    """The network call. Tests replace this to capture messages."""
    s = settings()
    context = ssl.create_default_context()
    if s["ssl"]:
        with smtplib.SMTP_SSL(s["host"], s["port"], timeout=15, context=context) as smtp:
            if s["username"]:
                smtp.login(s["username"], s["password"] or "")
            smtp.send_message(message)
        return
    with smtplib.SMTP(s["host"], s["port"], timeout=15) as smtp:
        if s["starttls"]:
            smtp.starttls(context=context)
        if s["username"]:
            smtp.login(s["username"], s["password"] or "")
        smtp.send_message(message)


def send(to: str, subject: str, text: str) -> None:
    """Deliver now. The callers check `rate_limit.mail_allowed` first (#458)."""
    subject = one_line(subject)
    try:
        deliver(build(to, subject, text))
        log.info("Email sent: %s", subject)
    except Exception:  # noqa: BLE001 — background task; never propagate
        log.exception("Could not send email (%s) via %s", subject, _smtp_host())
