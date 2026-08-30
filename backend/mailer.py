"""Outbound email — plain SMTP, off unless ``SMTP_HOST`` is set.

The only thing IPMaze mails today is the password-reset link. Settings are
read on every call so a test can flip them and so a container restart is
all a config change needs:

``SMTP_HOST``, ``SMTP_PORT`` (587), ``SMTP_USERNAME`` / ``SMTP_PASSWORD``
(optional), ``SMTP_STARTTLS`` (true — STARTTLS on a plain connection),
``SMTP_SSL`` (false — implicit TLS, e.g. port 465), ``SMTP_FROM``.

``send`` never raises: it runs in a background task after the response has
gone out, so a failure is logged, not surfaced (surfacing it would also tell
a caller that an email was attempted, i.e. that the account exists).
"""

from __future__ import annotations

import os
import smtplib
import ssl
from email.message import EmailMessage

from logging_config import get_logger

log = get_logger("mailer")


def configured() -> bool:
    return bool(os.getenv("SMTP_HOST", "").strip())


def settings() -> dict:
    host = os.getenv("SMTP_HOST", "").strip()
    return {
        "host": host,
        "port": int(os.getenv("SMTP_PORT", "587") or 587),
        "username": os.getenv("SMTP_USERNAME", "").strip() or None,
        "password": os.getenv("SMTP_PASSWORD", "") or None,
        "starttls": os.getenv("SMTP_STARTTLS", "true").lower() == "true",
        "ssl": os.getenv("SMTP_SSL", "false").lower() == "true",
        "from": os.getenv("SMTP_FROM", "").strip() or f"IPMaze <noreply@{host or 'localhost'}>",
    }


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
    try:
        deliver(build(to, subject, text))
        log.info("Email sent: %s", subject)
    except Exception:  # noqa: BLE001 — background task; never propagate
        log.exception("Could not send email (%s) via %s", subject, settings()["host"])
