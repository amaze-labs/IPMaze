"""Tenant-scoping helpers shared by every resource router.

Two scopes, selected by the presence of a valid `X-Tenant-ID` header
(resolved into a `RequestContext` by `get_context`):

  - PERSONAL scope (ctx.tenant_id is None): rows the caller owns directly,
    i.e. `user_id == caller AND tenant_id IS NULL`. Byte-for-byte identical
    to the pre-tenancy behavior.
  - TENANT scope (ctx.tenant_id set): rows whose `tenant_id` matches the
    active tenant, regardless of which member created them. Writes are
    gated by role via `require_write` / `require_admin` (in dependencies).

Personal and tenant rows never mix in a query: a personal row always has
`tenant_id IS NULL`, a tenant row always has it set.
"""

from api_errors import REGISTRY, api_error
from sqlmodel import Session

from dependencies import RequestContext


def owner_fields(ctx: RequestContext) -> dict:
    """Ownership/audit columns for a row created in the caller's scope.

    A tenant service account (ipmzt_ token) has no owning user: the row gets
    `user_id=None` and is attributed to the token via `created_by_token_id`.
    A real user (cookie / ipmz_ token) sets `user_id` and leaves the audit
    pointer NULL. `tenant_id` is set separately by the caller (always
    `ctx.tenant_id`)."""
    if ctx.service_account_id is not None:
        return {"user_id": None, "created_by_token_id": ctx.service_account_id}
    return {"user_id": ctx.user_id, "created_by_token_id": None}


def scope_list(stmt, model, ctx: RequestContext):
    """Add the scope predicate to a list/collection SELECT.

    Personal scope filters by owner AND `tenant_id IS NULL`; tenant scope
    filters by `tenant_id` only (any member sees every row in the tenant)."""
    if ctx.tenant_id is None:
        return stmt.where(model.user_id == ctx.user_id, model.tenant_id.is_(None))
    return stmt.where(model.tenant_id == ctx.tenant_id)


def ctx_owns(obj, ctx: RequestContext) -> bool:
    """True when `obj` belongs to the caller's current scope.

    Personal: the caller owns it directly and it is not in any tenant.
    Tenant: the row's tenant matches the active tenant."""
    if ctx.tenant_id is None:
        return obj.tenant_id is None and obj.user_id == ctx.user_id
    return obj.tenant_id == ctx.tenant_id


def scoped_get(session: Session, model, obj_id, ctx: RequestContext, not_found: str):
    """`session.get` + scope enforcement for single-row GET/PUT/DELETE and
    for cross-resource reference checks.

    - missing row              -> 404 `not_found`
    - found but out of scope   -> 404 `not_found`, in BOTH personal and
                                  tenant scope. The personal branch used
                                  to answer 403, which told the caller
                                  the UUID exists and belongs to someone
                                  else — an existence oracle.
    """
    obj = session.get(model, obj_id)
    if obj is None or not ctx_owns(obj, ctx):
        # `not_found` is a registry code (#332); a plain sentence still
        # works, as the pass-through `not_found` code.
        if not_found in REGISTRY:
            raise api_error(not_found)
        raise api_error("not_found", message=not_found)
    return obj
