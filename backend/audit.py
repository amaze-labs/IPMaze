"""
Audit-event recording service.

`record_audit` appends an `AuditEvent` to the caller's session (the request's
own commit persists it). Auditing is best-effort: any failure is swallowed and
logged so it can NEVER break the request it's describing. Retention is enforced
opportunistically — roughly one insert in `_PRUNE_THROTTLE` also prunes rows
older than `AUDIT_RETENTION_DAYS`, so we avoid a DELETE on every request.

This module intentionally has no FastAPI/router dependencies; the capture
wiring (middleware / per-route calls) lives elsewhere and just calls in here.
"""

import os
import random
from datetime import datetime, timedelta, timezone
from typing import Optional, Tuple
from uuid import UUID

from sqlmodel import Session, delete as sql_delete

from logging_config import get_logger, request_id_var

log = get_logger("audit")


def request_fields(request) -> dict:
    """Best-effort request context for an explicit `record_audit` call:
    {method, path, ip, request_id}. `request_id` comes from the contextvar
    the access-log middleware set for this request."""
    return {
        "method": request.method,
        "path": request.url.path,
        "ip": request.client.host if request.client else None,
        "request_id": request_id_var.get(),
    }

# Days of audit history to keep. Pruned opportunistically (see below).
AUDIT_RETENTION_DAYS = int(os.getenv("AUDIT_RETENTION_DAYS", "90"))

# Roughly 1-in-N inserts also triggers a prune, so retention is enforced
# without paying a DELETE on every audited request.
_PRUNE_THROTTLE = 50


def record_audit(
    session: Session,
    *,
    category: str,
    action: str,
    tenant_id: Optional[UUID] = None,
    actor_user_id: Optional[UUID] = None,
    actor_token_id: Optional[UUID] = None,
    actor_label: str,
    target_type: Optional[str] = None,
    target_id: Optional[str] = None,
    target_label: Optional[str] = None,
    status: Optional[int] = None,
    method: Optional[str] = None,
    path: Optional[str] = None,
    ip: Optional[str] = None,
    request_id: Optional[str] = None,
    metadata: Optional[dict] = None,
) -> None:
    """Add an AuditEvent to `session` (committed by the caller's request).

    Best-effort: never raises — a failure here must not break the operation
    being audited."""
    # Lazy import: keep audit.py importable independent of model load order.
    from models import AuditEvent

    try:
        event = AuditEvent(
            category=category,
            action=action,
            tenant_id=tenant_id,
            actor_user_id=actor_user_id,
            actor_token_id=actor_token_id,
            actor_label=actor_label,
            target_type=target_type,
            target_id=target_id,
            target_label=target_label,
            status=status,
            method=method,
            path=path,
            ip=ip,
            request_id=request_id,
            event_metadata=metadata,
        )
        session.add(event)

        # Opportunistic, throttled retention enforcement.
        if random.randint(1, _PRUNE_THROTTLE) == 1:
            prune_audit(session, AUDIT_RETENTION_DAYS)
    except Exception:
        log.warning("Failed to record audit event %r", action, exc_info=True)


def record_account_event(
    http_request,
    session: Session,
    *,
    action: str,
    actor_user_id: Optional[UUID],
    actor_label: str,
    metadata: Optional[dict] = None,
) -> None:
    """Account-level security event (tenant_id NULL) — login, MFA, password
    and token changes. Also marks the request as audited so the access
    middleware doesn't log it a second time. The caller commits."""
    record_audit(
        session,
        category="security",
        action=action,
        tenant_id=None,
        actor_user_id=actor_user_id,
        actor_label=actor_label,
        metadata=metadata,
        **request_fields(http_request),
    )
    http_request.state.audit_handled = True


def prune_audit(
    session: Session, retention_days: int = AUDIT_RETENTION_DAYS
) -> None:
    """Delete audit rows older than `retention_days`, and the addresses no
    token was used from since (#688). Best-effort; the DELETE
    is staged on `session` and committed alongside the caller's transaction."""
    from models import AuditEvent, TokenAddress

    try:
        cutoff = datetime.now(timezone.utc) - timedelta(days=retention_days)
        session.exec(
            sql_delete(AuditEvent).where(AuditEvent.created_at < cutoff)
        )
        session.exec(sql_delete(TokenAddress).where(TokenAddress.last_seen_at < cutoff))
    except Exception:
        log.warning("Audit prune failed", exc_info=True)


def actor_from_ctx(ctx) -> Tuple[Optional[UUID], Optional[UUID], str]:
    """Resolve a RequestContext into (actor_user_id, actor_token_id,
    actor_label). A service account contributes a token id; a real user
    contributes a user id. `actor_label` is the context's username
    ("svc:<name>" for tokens)."""
    if ctx.service_account_id is not None:
        return (None, ctx.service_account_id, ctx.username)
    return (ctx.user_id, None, ctx.username)
