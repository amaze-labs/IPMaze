from typing import Optional
from uuid import UUID

from fastapi import APIRouter, HTTPException, Depends, Query
from sqlmodel import Session, select

from models import (
    Cluster,
    Host,
    HostCreate,
    HostLabel,
    HostParent,
    HostParentInterface,
    HostRead,
    HostUpdate,
    Interface,
    Label,
    ParentInterfaceMap,
)
from dependencies import get_session, get_context, require_write, RequestContext
from routers._scope import owner_fields, scope_list, scoped_get

router = APIRouter(dependencies=[Depends(get_context)])


def _validate_parent_host(
    session: Session,
    parent_host_id: UUID | None,
    self_kind: str,
    self_id: UUID | None,
    ctx: RequestContext,
    effective_cluster_id: UUID | None,
) -> None:
    """Validate one `parent_host_id` against the invariants:

      - Only a host with kind == "virtual" may have a parent.
      - The parent must exist, be in the same scope, and be kind == "physical".
      - A host cannot be its own parent.
      - The VM must have a cluster, and the parent must belong to that same
        cluster (HA placement is cluster-bound, #69).
    """
    if parent_host_id is None:
        return
    if self_kind != "virtual":
        raise HTTPException(
            status_code=422,
            detail="Only VMs (kind=virtual) can be assigned to a parent host",
        )
    if self_id is not None and parent_host_id == self_id:
        raise HTTPException(
            status_code=422,
            detail="A host cannot be its own parent",
        )
    if effective_cluster_id is None:
        raise HTTPException(
            status_code=422,
            detail="Set a cluster before adding parent nodes",
        )
    parent_db = scoped_get(
        session, Host, parent_host_id, ctx,
        f"Parent host {parent_host_id} not found",
    )
    if parent_db.kind != "physical":
        raise HTTPException(
            status_code=422,
            detail="Parent host must be a physical host",
        )
    if parent_db.cluster_id != effective_cluster_id:
        raise HTTPException(
            status_code=422,
            detail="Parent nodes must belong to the VM's cluster",
        )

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
            raise HTTPException(
                status_code=400,
                detail="Parent host chain would form a cycle",
            )
        visited.add(cursor.id)
        if cursor.parent_host_id is None:
            break
        cursor = session.get(Host, cursor.parent_host_id)
    else:
        raise HTTPException(
            status_code=400,
            detail="Parent host chain exceeds 32 hops",
        )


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
        scoped_get(session, Label, lid, ctx, f"Label {lid} not found")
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
    effective_cluster_id: UUID | None,
    self_id: UUID | None,
):
    """Validate every parent in the eligible set, then replace the VM's
    HostParent rows with the deduped set. Order-preserving dedup so the
    primary-defaulting logic in the callers stays predictable."""
    deduped = list(dict.fromkeys(parent_ids))
    for pid in deduped:
        _validate_parent_host(
            session, pid, effective_kind, self_id, ctx, effective_cluster_id
        )
    existing = session.exec(
        select(HostParent).where(HostParent.vm_host_id == vm_host_id)
    ).all()
    for r in existing:
        session.delete(r)
    for pid in deduped:
        session.add(HostParent(vm_host_id=vm_host_id, parent_host_id=pid))


def _parent_interfaces_for_host(
    session: Session, vm_host_id: UUID
) -> list[ParentInterfaceMap]:
    """The VM's per-parent interface mappings (#75), grouped by parent node."""
    rows = session.exec(
        select(HostParentInterface).where(
            HostParentInterface.vm_host_id == vm_host_id
        )
    ).all()
    grouped: dict[UUID, list[UUID]] = {}
    for r in rows:
        grouped.setdefault(r.parent_host_id, []).append(r.interface_id)
    return [
        ParentInterfaceMap(parent_host_id=p, interface_ids=ifaces)
        for p, ifaces in grouped.items()
    ]


def _parent_interfaces_by_host(
    session: Session, host_ids: list[UUID]
) -> dict[UUID, list[ParentInterfaceMap]]:
    """Batched variant of `_parent_interfaces_for_host` for the list endpoint."""
    if not host_ids:
        return {}
    rows = session.exec(
        select(HostParentInterface).where(
            HostParentInterface.vm_host_id.in_(host_ids)
        )
    ).all()
    tmp: dict[UUID, dict[UUID, list[UUID]]] = {hid: {} for hid in host_ids}
    for r in rows:
        tmp[r.vm_host_id].setdefault(r.parent_host_id, []).append(r.interface_id)
    return {
        hid: [
            ParentInterfaceMap(parent_host_id=p, interface_ids=ifaces)
            for p, ifaces in by_parent.items()
        ]
        for hid, by_parent in tmp.items()
    }


def _prune_orphan_parent_interfaces(
    session: Session, vm_host_id: UUID, eligible_parent_ids: set[UUID]
):
    """Drop host_parent_interface rows whose parent is no longer in the VM's
    eligible set (host_parent has no FK to the interface table, so a parent
    leaving the set is pruned explicitly)."""
    for r in session.exec(
        select(HostParentInterface).where(
            HostParentInterface.vm_host_id == vm_host_id
        )
    ).all():
        if r.parent_host_id not in eligible_parent_ids:
            session.delete(r)


def _replace_host_parent_interfaces(
    session: Session,
    vm_host_id: UUID,
    ctx: RequestContext,
    maps: list[ParentInterfaceMap],
    eligible_parent_ids: set[UUID],
):
    """Validate every (parent, interface) mapping, then replace the VM's
    host_parent_interface rows with the deduped set. Selection is otherwise
    unconstrained — the only rules are membership in the eligible set and that
    each interface belongs to its parent node."""
    triples: set[tuple[UUID, UUID]] = set()
    for m in maps:
        if m.parent_host_id not in eligible_parent_ids:
            raise HTTPException(
                status_code=422,
                detail="Cannot map interfaces for a node that is not an eligible parent",
            )
        for iid in m.interface_ids:
            iface = scoped_get(
                session, Interface, iid, ctx, f"Interface {iid} not found"
            )
            if iface.host_id != m.parent_host_id:
                raise HTTPException(
                    status_code=422,
                    detail=f"Interface {iid} does not belong to parent node {m.parent_host_id}",
                )
            triples.add((m.parent_host_id, iid))
    existing = session.exec(
        select(HostParentInterface).where(
            HostParentInterface.vm_host_id == vm_host_id
        )
    ).all()
    for r in existing:
        session.delete(r)
    for pid, iid in triples:
        session.add(
            HostParentInterface(
                vm_host_id=vm_host_id, parent_host_id=pid, interface_id=iid
            )
        )


def _serialize_host(
    session: Session,
    host: Host,
    labels_by_host: dict[UUID, list[UUID]] | None = None,
    parents_by_host: dict[UUID, list[UUID]] | None = None,
    parent_interfaces_by_host: dict[UUID, list[ParentInterfaceMap]] | None = None,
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
    if parent_interfaces_by_host is not None:
        parent_interfaces = parent_interfaces_by_host.get(host.id, [])
    else:
        parent_interfaces = _parent_interfaces_for_host(session, host.id)
    return {
        "id": host.id,
        "hostname": host.hostname,
        "description": host.description,
        "kind": host.kind,
        "cluster_id": host.cluster_id,
        "parent_host_id": host.parent_host_id,
        "user_id": host.user_id,
        "tenant_id": host.tenant_id,
        "label_ids": label_ids,
        "parent_host_ids": parent_ids,
        "parent_interfaces": parent_interfaces,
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


@router.post("/api/hosts", response_model=HostRead, tags=["hosts"])
def create_host(
    host: HostCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)

    # Verify all labels exist and are in scope before inserting anything.
    for lid in set(host.label_ids):
        scoped_get(session, Label, lid, ctx, f"Label {lid} not found")
    if host.cluster_id is not None:
        scoped_get(session, Cluster, host.cluster_id, ctx, f"Cluster {host.cluster_id} not found")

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
            raise HTTPException(
                status_code=422,
                detail="The primary parent must be one of the eligible nodes",
            )
        primary = host.parent_host_id
    else:
        primary = eff_set[0]

    db_host = Host(
        hostname=host.hostname,
        description=host.description,
        kind=host.kind,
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
        session, db_host.id, ctx, eff_set, host.kind, host.cluster_id, db_host.id
    )
    # Per-parent interface mappings (#75), validated against the eligible set.
    _replace_host_parent_interfaces(
        session, db_host.id, ctx, host.parent_interfaces, set(eff_set)
    )

    session.commit()
    session.refresh(db_host)
    return _serialize_host(session, db_host)


@router.put("/api/hosts/{host_id}", response_model=HostRead, tags=["hosts"])
def update_host(
    host_id: UUID,
    host: HostUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    host_db = scoped_get(session, Host, host_id, ctx, "Host not found")

    update_data = host.model_dump(exclude_unset=True)
    new_label_ids = update_data.pop("label_ids", None)
    # `parent_host_ids` / `parent_interfaces` aren't Host columns — pull them
    # out. None = not sent.
    new_parent_ids = update_data.pop("parent_host_ids", None)
    # Remove the key from update_data (not a Host column); use the TYPED value
    # off the model. None = not sent / null (untouched); [] = clear.
    update_data.pop("parent_interfaces", None)
    new_parent_interfaces = host.parent_interfaces

    # If client sent label_ids (even empty list), replace associations.
    if new_label_ids is not None:
        _replace_host_labels(session, host_id, ctx, new_label_ids)

    # If client sent cluster_id (including None to clear), validate scope
    # when it's a real UUID. We need the `in update_data` check (not `is not
    # None`) because `null` means "detach from current cluster".
    if "cluster_id" in update_data and update_data["cluster_id"] is not None:
        scoped_get(
            session, Cluster, update_data["cluster_id"], ctx,
            f"Cluster {update_data['cluster_id']} not found",
        )

    # The eligible-parent set and primary are validated against the EFFECTIVE
    # kind AND cluster (use a value sent in this same request, else the row's),
    # since a host can flip kind / change cluster and gain parents at once.
    effective_kind = update_data.get("kind", host_db.kind)
    effective_cluster_id = (
        update_data["cluster_id"]
        if "cluster_id" in update_data
        else host_db.cluster_id
    )

    if new_parent_ids is not None:
        # Explicit set replaces the eligible nodes; resolve the primary.
        eff_set = list(dict.fromkeys(new_parent_ids))
        explicit_primary = update_data.get("parent_host_id")
        if not eff_set:
            primary = None
        elif "parent_host_id" in update_data and explicit_primary is not None:
            if explicit_primary not in eff_set:
                raise HTTPException(
                    status_code=422,
                    detail="The primary parent must be one of the eligible nodes",
                )
            primary = explicit_primary
        elif host_db.parent_host_id in eff_set:
            primary = host_db.parent_host_id
        else:
            primary = eff_set[0]
        _replace_host_parents(
            session, host_db.id, ctx, eff_set,
            effective_kind, effective_cluster_id, host_db.id,
        )
        update_data["parent_host_id"] = primary  # applied by the setattr loop
    elif "parent_host_id" in update_data:
        # Single-parent backward-compat: the eligible set mirrors the primary.
        p = update_data["parent_host_id"]
        _replace_host_parents(
            session, host_db.id, ctx, [p] if p is not None else [],
            effective_kind, effective_cluster_id, host_db.id,
        )

    # Flipping virtual → physical with no explicit parents in this request is
    # now incoherent — clear the primary, the whole eligible set, AND all
    # per-parent interface mappings.
    flipped_to_physical = (
        "kind" in update_data
        and update_data["kind"] == "physical"
        and new_parent_ids is None
        and "parent_host_id" not in update_data
    )
    if flipped_to_physical:
        host_db.parent_host_id = None
        for r in session.exec(
            select(HostParent).where(HostParent.vm_host_id == host_db.id)
        ).all():
            session.delete(r)
        for r in session.exec(
            select(HostParentInterface).where(
                HostParentInterface.vm_host_id == host_db.id
            )
        ).all():
            session.delete(r)
    else:
        # The effective eligible set after any parent-set changes above (the
        # replace flushes on the next query). Prune interface mappings whose
        # parent has left the set, then apply an explicit mapping if sent.
        eligible_parent_ids = set(
            _parent_host_ids_for_host(session, host_db.id)
        )
        _prune_orphan_parent_interfaces(
            session, host_db.id, eligible_parent_ids
        )
        if new_parent_interfaces is not None:
            _replace_host_parent_interfaces(
                session, host_db.id, ctx, new_parent_interfaces,
                eligible_parent_ids,
            )

    for key, value in update_data.items():
        setattr(host_db, key, value)

    session.add(host_db)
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
    parent_ifaces_by_host = _parent_interfaces_by_host(session, host_ids)
    return [
        _serialize_host(
            session, h, labels_by_host, parents_by_host, parent_ifaces_by_host
        )
        for h in hosts
    ]


@router.get("/api/hosts/{host_id}", response_model=HostRead, tags=["hosts"])
def read_host(
    host_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    host_db = scoped_get(session, Host, host_id, ctx, "Host not found")
    return _serialize_host(session, host_db)


@router.delete("/api/hosts/{host_id}", tags=["hosts"])
def delete_host(
    host_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """DB-level cascade removes all child Interfaces, HostLabel, HostParent and
    HostParentInterface rows (as the VM or as a parent); a deleted parent also
    SET NULLs any VM's primary parent_host_id."""
    require_write(ctx)
    host_db = scoped_get(session, Host, host_id, ctx, "Host not found")

    session.delete(host_db)
    session.commit()
    return {"message": "Host deleted"}
