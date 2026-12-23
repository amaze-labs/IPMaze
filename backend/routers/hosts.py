from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from api_errors import api_error
from sqlmodel import Session, select

from db_lock import lock_row
from models import (
    HOST_ROLE_ROUTER,
    Cluster,
    Host,
    HostCreate,
    HostLabel,
    HostParent,
    HostRead,
    HostUpdate,
    Interface,
    Label,
    Uplink,
)
from dependencies import get_session, get_context, require_write, RequestContext
from routers._ha import clear_ha_placement, drop_stale_bridges, prune_inconsistent_parents
from routers._scope import ctx_owns, owner_fields, scope_list, scoped_get

router = APIRouter(dependencies=[Depends(get_context)])



def _validate_parent_host(
    session: Session,
    parent_host_id: UUID | None,
    self_kind: str,
    self_id: UUID | None,
    ctx: RequestContext,
) -> Host | None:
    """Validate one `parent_host_id` against the invariants:

      - Only a host with kind == "virtual" may have a parent.
      - The parent must exist, be in the same scope, and be kind == "physical".
      - A host cannot be its own parent.

    The VM's OWN cluster is deliberately NOT consulted (#133): `cluster_id`
    records what a host runs, placement records what it runs on. The
    set-level rule (all eligible nodes in one cluster) is checked by
    `_replace_host_parents`, which is why the validated parent is returned.
    """
    if parent_host_id is None:
        return None
    if self_kind != "virtual":
        raise api_error("parent_requires_vm")
    if self_id is not None and parent_host_id == self_id:
        raise api_error("host_own_parent")
    parent_db = scoped_get(
        session, Host, parent_host_id, ctx,
        "parent_host_ref_not_found", host_id=parent_host_id,
    )
    if parent_db.kind != "physical":
        raise api_error("parent_not_physical")
    # Defensive cycle detection. Today's invariants (parents must be
    # physical; physical hosts cannot themselves have a parent) already
    # rule out cycles, but a future rule relaxation could re-introduce
    # the possibility — and the walk is cheap. 32-hop cap also catches
    # unintentionally deep chains.
    visited: set[UUID] = set()
    if self_id is not None:
        visited.add(self_id)
    cursor: Host | None = parent_db
    for _ in range(32):
        if cursor is None:
            break
        if cursor.id in visited:
            raise api_error("parent_chain_cycle")
        visited.add(cursor.id)
        if cursor.parent_host_id is None:
            break
        cursor = session.get(Host, cursor.parent_host_id)
    else:
        raise api_error("parent_chain_too_deep")

    return parent_db


def _label_ids_for_host(session: Session, host_id: UUID) -> list[UUID]:
    rows = session.exec(
        select(HostLabel).where(HostLabel.host_id == host_id)
    ).all()
    return [r.label_id for r in rows]


def _replace_host_labels(
    session: Session,
    host_id: UUID,
    ctx: RequestContext,
    label_ids: list[UUID],
):
    # Validate every label is in the caller's scope first.
    for lid in set(label_ids):
        scoped_get(session, Label, lid, ctx, "label_ref_not_found", label_id=lid)
    # Remove existing associations.
    existing = session.exec(
        select(HostLabel).where(HostLabel.host_id == host_id)
    ).all()
    for r in existing:
        session.delete(r)
    # Insert new ones (deduplicated).
    for lid in set(label_ids):
        session.add(HostLabel(host_id=host_id, label_id=lid))


def _parent_host_ids_for_host(session: Session, host_id: UUID) -> list[UUID]:
    rows = session.exec(
        select(HostParent).where(HostParent.vm_host_id == host_id)
    ).all()
    return [r.parent_host_id for r in rows]


def _parents_by_host(
    session: Session, host_ids: list[UUID]
) -> dict[UUID, list[UUID]]:
    """Batched variant of `_parent_host_ids_for_host` for the list endpoint."""
    if not host_ids:
        return {}
    rows = session.exec(
        select(HostParent).where(HostParent.vm_host_id.in_(host_ids))
    ).all()
    out: dict[UUID, list[UUID]] = {hid: [] for hid in host_ids}
    for r in rows:
        out[r.vm_host_id].append(r.parent_host_id)
    return out


def _replace_host_parents(
    session: Session,
    vm_host_id: UUID,
    ctx: RequestContext,
    parent_ids: list[UUID],
    effective_kind: str,
    self_id: UUID | None,
):
    """Validate every parent in the eligible set, then replace the VM's
    HostParent rows with the deduped set. Order-preserving dedup so the
    callers stay predictable.

    Set-level invariant (#133): every eligible node belongs to the SAME
    cluster. Not the VM's cluster — theirs. Failover peers have to be
    coherent with one another, and it keeps a VM attributable to exactly one
    hypervisor cluster when the guest list is derived."""
    deduped = list(dict.fromkeys(parent_ids))
    parents = [
        _validate_parent_host(session, pid, effective_kind, self_id, ctx)
        for pid in deduped
    ]
    if len({p.cluster_id for p in parents if p is not None}) > 1:
        raise api_error("placement_mixed_clusters")
    existing = session.exec(
        select(HostParent).where(HostParent.vm_host_id == vm_host_id)
    ).all()
    for r in existing:
        session.delete(r)
    for pid in deduped:
        session.add(HostParent(vm_host_id=vm_host_id, parent_host_id=pid))


def _serialize_host(
    session: Session,
    host: Host,
    labels_by_host: dict[UUID, list[UUID]] | None = None,
    parents_by_host: dict[UUID, list[UUID]] | None = None,
) -> dict:
    """Serialize a single host. The list endpoint pre-fetches every
    host_label row in a single query and passes the resulting
    `host_id -> [label_id, ...]` map via `labels_by_host`. Single-host
    endpoints (`GET /api/hosts/{id}`, create / update return paths)
    don't bother and fall back to the per-host query — exactly one
    query each, so no N+1."""
    if labels_by_host is not None:
        label_ids = labels_by_host.get(host.id, [])
    else:
        label_ids = _label_ids_for_host(session, host.id)
    if parents_by_host is not None:
        parent_ids = parents_by_host.get(host.id, [])
    else:
        parent_ids = _parent_host_ids_for_host(session, host.id)
    return {
        "id": host.id,
        "hostname": host.hostname,
        "description": host.description,
        "kind": host.kind,
        "role": host.role,
        "cluster_id": host.cluster_id,
        "parent_host_id": host.parent_host_id,
        "user_id": host.user_id,
        "tenant_id": host.tenant_id,
        "external_source": host.external_source,
        "external_id": host.external_id,
        "label_ids": label_ids,
        "parent_host_ids": parent_ids,
        "created_at": host.created_at,
        "updated_at": host.updated_at,
    }


def _labels_by_host(
    session: Session, host_ids: list[UUID]
) -> dict[UUID, list[UUID]]:
    """Batched variant of `_label_ids_for_host` for the list endpoint.
    One IN-query, group in Python. Empty input → empty dict."""
    if not host_ids:
        return {}
    rows = session.exec(
        select(HostLabel).where(HostLabel.host_id.in_(host_ids))
    ).all()
    out: dict[UUID, list[UUID]] = {hid: [] for hid in host_ids}
    for r in rows:
        out[r.host_id].append(r.label_id)
    return out


@router.post("/api/hosts", status_code=201, response_model=HostRead, tags=["hosts"])
def create_host(
    host: HostCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Create a host; its interfaces are separate (`POST /api/interfaces`).
    `kind` is `physical` or `virtual`. Only a virtual host has parents:
    `parent_host_ids` lists the physical nodes it may run on (all in one
    cluster), `parent_host_id` the current one, optional — leave it empty
    when it is not known. `cluster_id` is what the host itself runs."""
    require_write(ctx)

    # Verify all labels exist and are in scope before inserting anything.
    for lid in set(host.label_ids):
        scoped_get(session, Label, lid, ctx, "label_ref_not_found", label_id=lid)
    if host.cluster_id is not None:
        scoped_get(session, Cluster, host.cluster_id, ctx, "cluster_ref_not_found", cluster_id=host.cluster_id)

    # Resolve the eligible HA placement set and the primary among it. An
    # explicit set wins; otherwise a lone parent_host_id is the single-parent
    # backward-compat path (set = [parent_host_id]).
    if host.parent_host_ids:
        eff_set = list(dict.fromkeys(host.parent_host_ids))
    elif host.parent_host_id is not None:
        eff_set = [host.parent_host_id]
    else:
        eff_set = []
    if not eff_set:
        primary = None
    elif host.parent_host_id is not None:
        if host.parent_host_id not in eff_set:
            raise api_error("primary_parent_not_eligible")
        primary = host.parent_host_id
    else:
        # No primary given: the current node is UNKNOWN, and that is a real
        # answer for a VM under HA (#133). Never guess `eff_set[0]` — a
        # failover would make the guess a lie the API then presents as fact.
        primary = None

    db_host = Host(
        hostname=host.hostname,
        description=host.description,
        kind=host.kind,
        role=host.role,
        cluster_id=host.cluster_id,
        parent_host_id=primary,
        external_source=host.external_source,
        external_id=host.external_id,
        tenant_id=ctx.tenant_id,
        **owner_fields(ctx),
    )
    session.add(db_host)
    session.flush()  # populate db_host.id

    for lid in set(host.label_ids):
        session.add(HostLabel(host_id=db_host.id, label_id=lid))

    # Validates each parent (kind/scope/cluster/cycle) and writes the set.
    _replace_host_parents(
        session, db_host.id, ctx, eff_set, host.kind, db_host.id
    )

    session.commit()
    session.refresh(db_host)
    return _serialize_host(session, db_host)


@router.put("/api/hosts/{host_id:uuid}", response_model=HostRead, tags=["hosts"])
def update_host(
    host_id: UUID,
    host: HostUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    host_db = scoped_get(session, Host, host_id, ctx, "host_not_found")

    update_data = host.model_dump(exclude_unset=True)
    remove_uplinks = update_data.pop("remove_uplinks", None)
    # A router's Internet lines (#597) go only when asked, never behind the
    # user. Held first: a line can be recorded meanwhile.
    if "role" in update_data or remove_uplinks:
        lock_row(session, Host, host_id, key_share=True)
        session.expire(host_db)
        host_db = scoped_get(session, Host, host_id, ctx, "host_not_found")
        lines = session.exec(
            select(Uplink).join(Interface, Interface.id == Uplink.interface_id).where(Interface.host_id == host_id)
        ).all()
        if lines and not remove_uplinks and update_data.get("role", host_db.role) != HOST_ROLE_ROUTER:
            raise api_error("host_has_uplinks", hostname=host_db.hostname)
        for line in lines if remove_uplinks else ():
            session.delete(line)
    new_label_ids = update_data.pop("label_ids", None)
    # `parent_host_ids` isn't a Host column — pull it out. None = not sent.
    new_parent_ids = update_data.pop("parent_host_ids", None)

    # If client sent label_ids (even empty list), replace associations.
    if new_label_ids is not None:
        _replace_host_labels(session, host_id, ctx, new_label_ids)

    # If client sent cluster_id (including None to clear), validate scope
    # when it's a real UUID. We need the `in update_data` check (not `is not
    # None`) because `null` means "detach from current cluster".
    if "cluster_id" in update_data and update_data["cluster_id"] is not None:
        scoped_get(
            session, Cluster, update_data["cluster_id"], ctx,
            "cluster_ref_not_found", cluster_id=update_data["cluster_id"],
        )

    # The eligible-parent set is validated against the EFFECTIVE kind (a value
    # sent in this same request, else the row's), since a host can flip kind
    # and gain parents at once. The cluster no longer takes part (#133).
    effective_kind = update_data.get("kind", host_db.kind)

    if new_parent_ids is not None:
        # Explicit set replaces the eligible nodes; resolve the primary.
        eff_set = list(dict.fromkeys(new_parent_ids))
        if not eff_set:
            primary = None
        elif "parent_host_id" in update_data:
            # Sent explicitly, `null` included: `null` means "eligible on
            # these nodes, current one unknown" and is preserved as such.
            explicit_primary = update_data["parent_host_id"]
            if explicit_primary is not None and explicit_primary not in eff_set:
                raise api_error("primary_parent_not_eligible")
            primary = explicit_primary
        elif host_db.parent_host_id in eff_set:
            primary = host_db.parent_host_id
        else:
            # The old primary is no longer eligible and no new one was named:
            # unknown, not the first node of the set.
            primary = None
        _replace_host_parents(
            session, host_db.id, ctx, eff_set, effective_kind, host_db.id,
        )
        update_data["parent_host_id"] = primary  # applied by the setattr loop
    elif "parent_host_id" in update_data:
        # Single-parent backward-compat: naming a primary alone makes it the
        # whole eligible set. Clearing it alone only forgets WHERE the VM is
        # running — the eligible set survives, because "I lost track of the
        # node" is not "this VM may no longer run anywhere" (#133). Send
        # `parent_host_ids: []` to drop the placement itself.
        p = update_data["parent_host_id"]
        if p is not None:
            _replace_host_parents(
                session, host_db.id, ctx, [p], effective_kind, host_db.id,
            )

    # A VM changing cluster keeps its placement: the two are independent
    # (#133). A physical NODE changing cluster can break the set-level rule
    # for the VMs it hosts, so those sets are pruned — after the new
    # cluster_id is applied below, since that is what decides who disagrees.
    node_cluster_changes = (
        host_db.kind == "physical"
        and "cluster_id" in update_data
        and update_data["cluster_id"] != host_db.cluster_id
    )

    # Flipping virtual → physical with no explicit parents in this request is
    # now incoherent — clear the primary and the whole eligible set. A null
    # primary names no parent either (#538).
    flipped_to_physical = (
        "kind" in update_data
        and update_data["kind"] == "physical"
        and new_parent_ids is None
        and update_data.get("parent_host_id") is None
    )
    if flipped_to_physical:
        clear_ha_placement(session, host_db)

    # The other way round, a node that VMs run on can't stop being physical:
    # only a physical host is a parent, and dropping their placement here
    # would rewrite those VMs behind the user (#394). Move them first.
    if (
        update_data.get("kind") == "virtual"
        and host_db.kind == "physical"
        and session.exec(
            select(HostParent.vm_host_id)
            .where(HostParent.parent_host_id == host_db.id)
            .limit(1)
        ).first()
        is not None
    ):
        raise api_error("host_runs_vms", hostname=host_db.hostname)
    # Nor can a host on the air: a VM is bridged, never on a Wi-Fi (#204,
    # #538). Disconnect it first.
    if (
        update_data.get("kind") == "virtual"
        and host_db.kind == "physical"
        and session.exec(
            select(Interface.id).where(Interface.host_id == host_db.id, Interface.wifi_id.is_not(None)).limit(1)
        ).first()
        is not None
    ):
        raise api_error("host_on_wifi", hostname=host_db.hostname)
    # Nor one powered over a cable (#583): a VM has no port to take PoE from.
    if (
        update_data.get("kind") == "virtual"
        and host_db.kind == "physical"
        and session.exec(
            select(Interface.id).where(Interface.host_id == host_db.id, Interface.poe_needed.is_not(None)).limit(1)
        ).first()
        is not None
    ):
        raise api_error("host_takes_poe", hostname=host_db.hostname)

    for key, value in update_data.items():
        setattr(host_db, key, value)

    session.add(host_db)
    if node_cluster_changes:
        session.flush()
        prune_inconsistent_parents(session, host_db)
    if new_parent_ids is not None or {"parent_host_id", "kind"} & update_data.keys():
        drop_stale_bridges(session, host_db.id)
    session.commit()
    session.refresh(host_db)
    return _serialize_host(session, host_db)


@router.get("/api/hosts", response_model=list[HostRead], tags=["hosts"])
def read_hosts(
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
    external_source: Optional[str] = Query(default=None),
):
    statement = scope_list(select(Host), Host, ctx)
    if external_source is not None:
        statement = statement.where(Host.external_source == external_source)
    hosts = session.exec(statement).all()
    host_ids = [h.id for h in hosts]
    labels_by_host = _labels_by_host(session, host_ids)
    parents_by_host = _parents_by_host(session, host_ids)
    return [
        _serialize_host(session, h, labels_by_host, parents_by_host)
        for h in hosts
    ]


@router.get("/api/hosts/{host_id:uuid}", response_model=HostRead, tags=["hosts"])
def read_host(
    host_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    host_db = scoped_get(session, Host, host_id, ctx, "host_not_found")
    return _serialize_host(session, host_db)


@router.delete("/api/hosts/{host_id:uuid}", tags=["hosts"])
def delete_host(
    host_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """DB-level cascade removes all child Interfaces, HostLabel and HostParent
    rows (as the VM or as a parent); a deleted parent also SET NULLs any VM's
    primary parent_host_id."""
    require_write(ctx)
    host_db = scoped_get(session, Host, host_id, ctx, "host_not_found")

    session.delete(host_db)
    session.commit()
    return {"message": "Host deleted"}
