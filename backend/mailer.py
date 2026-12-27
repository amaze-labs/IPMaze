"""Outbound email — plain SMTP, off unless ``SMTP_HOST`` is set.

IPMaze mails links (password reset, invitation, email confirmation) and notices
without one (a passkey added or removed). Settings
are read on every call so a test can flip them and so a container restart is
all a config change needs:

``SMTP_HOST``, ``SMTP_PORT`` (587), ``SMTP_USERNAME`` / ``SMTP_PASSWORD``
(optional), ``SMTP_STARTTLS`` (true — STARTTLS on a plain connection),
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

from logging_config import get_logger

log = get_logger("mailer")


def _smtp_host() -> str:
    return os.getenv("SMTP_HOST", "").strip()


def public_base_url() -> str | None:
    """Where the SPA lives, for the links in emails: ``PUBLIC_BASE_URL``
    without its trailing slash, or None when it is unset or not an absolute
    ``http(s)://`` URL."""
    value = os.getenv("PUBLIC_BASE_URL", "").strip().rstrip("/")
    try:
        parts = urlsplit(value)
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return None
    if parts.query or parts.fragment:
        return None
    if parts.username or parts.password:
        # credentials would end up in every emailed link
        return None
    try:
        port = parts.port
    except ValueError:
        # non-numeric or out-of-range port; urlsplit only raises on access
        return None
    if port == 0:
        return None
    return value


def configured() -> bool:
    """Email is on: somewhere to send it from and a trusted address for the
    links in it."""
    return bool(_smtp_host()) and public_base_url() is not None


def misconfiguration() -> str | None:
    """Why email is off although ``SMTP_HOST`` is set, for the startup log."""
    if not _smtp_host() or public_base_url() is not None:
        return None
    if os.getenv("PUBLIC_BASE_URL", "").strip():
        return (
            "PUBLIC_BASE_URL is not an absolute http(s):// URL; emailed links "
            "(password recovery) stay off until it is (e.g. https://ipmaze.example.com)."
        )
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
        "username": os.getenv("SMTP_USERNAME", "").strip() or None,
        "password": os.getenv("SMTP_PASSWORD", "") or None,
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
        log.exception("Could not send email (%s) via %s", subject, settings()["host"])
