import { Link } from "react-router-dom";
import { Cable, Layers, Pencil, Trash2, Unplug, X } from "lucide-react";

import type { ApplianceOverview, PortPeer, OverviewPort } from "@/api/schemas";
import { ApplianceKindIcon, PeerAddressView } from "@/components/appliances/parts";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { KindIcon } from "@/components/hosts/parts/HostBits";
import { Button } from "@/components/ui/Button";
import { peerAddress, peerLabel } from "@/lib/appliances";
import { portName } from "@/lib/ports";
import { cn, plural } from "@/lib/utils";
import { eyebrow } from "@/components/common/Section";
import { Chip } from "@/components/common/Chip";

type ApplianceBond = ApplianceOverview["bonds"][number];

const peerHref = (peer: PortPeer) => (peer.kind === "host" ? `/hosts/${peer.host_id}` : `/appliances/${peer.appliance_id}`);

/** The far end of a cable, in its entity's colour (the front panel's: hosts
 *  green, appliances orange), linking to its page. */
export function PeerLink({ peer, className }: { peer: PortPeer; className?: string }) {
  return (
    <Link
      to={peerHref(peer)}
      className={cn(
        "inline-flex min-w-0 items-center gap-1.5 font-mono hover:underline",
        peer.kind === "host" ? "text-success-fg" : "text-appliance-fg",
        className
      )}
    >
      {peer.kind === "host"
        ? peer.host_kind && <KindIcon kind={peer.host_kind} size={13} className="shrink-0" />
        : peer.appliance_kind && <ApplianceKindIcon kind={peer.appliance_kind} size={13} />}
      <span className="truncate">{peerLabel(peer)}</span>
    </Link>
  );
}

/** A LAG: its members in order (the first is the primary of an
 *  active-backup), each with what it is cabled to, and what to do with it. */
function BondBox({
  a,
  bond,
  current,
  canWrite,
  onSelectPort,
  onEdit,
  onConnect,
  onDelete,
}: {
  a: ApplianceOverview;
  bond: ApplianceBond;
  current: string;
  canWrite: boolean;
  onSelectPort: (portId: string) => void;
  onEdit: () => void;
  onConnect: () => void;
  onDelete: () => void;
}) {
  const byId = new Map(a.ports.map((p) => [p.id, p]));
  return (
    <div className="flex flex-col gap-2 rounded-2xl border border-lag/30 bg-lag/[0.05] px-3 py-2.5">
      <div className="flex items-baseline gap-2">
        <span className={eyebrow}>LAG</span>
        <span className="min-w-0 truncate font-mono text-sm text-lag-fg">{bond.name}</span>
        <span className="ml-auto shrink-0 font-mono text-[11.5px] text-default-400">{bond.mode}</span>
      </div>
      <ol className="flex flex-col gap-1 text-[12.5px]">
        {bond.member_ids.map((id, i) => {
          const p = byId.get(id);
          if (!p) return null;
          return (
            <li key={id} className="flex min-w-0 items-center gap-2">
              <button
                type="button"
                onClick={() => onSelectPort(id)}
                aria-current={id === current || undefined}
                title={portName(p, a.kind)}
                className={cn(
                  "min-w-[58px] max-w-[45%] shrink-0 truncate text-left font-mono hover:text-foreground",
                  id === current ? "text-foreground" : "text-default-400"
                )}
              >
                {portName(p, a.kind)}
              </button>
              {p.peer ? <PeerLink peer={p.peer} /> : <span className="text-default-400">free</span>}
              {bond.mode === "active-backup" && i === 0 && (
                <Chip uppercase className="ml-auto">
                  primary
                </Chip>
              )}
            </li>
          );
        })}
      </ol>
      <div className="flex flex-wrap gap-2">
        <ReadOnlyTooltip show={!canWrite}>
          <Button variant="outline" size="sm" startContent={<Pencil size={13} />} isDisabled={!canWrite} onPress={onEdit}>
            Edit bond
          </Button>
        </ReadOnlyTooltip>
        <ReadOnlyTooltip show={!canWrite}>
          <Button variant="outline" size="sm" startContent={<Cable size={13} />} isDisabled={!canWrite} onPress={onConnect}>
            Connect bond
          </Button>
        </ReadOnlyTooltip>
        <ReadOnlyTooltip show={!canWrite}>
          <Button variant="danger-soft" size="sm" startContent={<Trash2 size={13} />} isDisabled={!canWrite} onPress={onDelete}>
            Delete bond
          </Button>
        </ReadOnlyTooltip>
      </div>
    </div>
  );
}

/** The selected port: what it is, its LAG, and what is on the other end. */
export function PortInspector({
  a,
  port,
  canWrite,
  onClose,
  onEdit,
  onConnect,
  onDisconnect,
  onSelectPort,
  onEditBond,
  onConnectBond,
  onDeleteBond,
}: {
  a: ApplianceOverview;
  port: OverviewPort | null;
  canWrite: boolean;
  onClose: () => void;
  onEdit: () => void;
  onConnect: () => void;
  onDisconnect: () => void;
  /** Open another port here (a bond member). */
  onSelectPort: (portId: string) => void;
  onEditBond: (bond: ApplianceBond) => void;
  onConnectBond: (bond: ApplianceBond) => void;
  onDeleteBond: (bond: ApplianceBond) => void;
}) {
  if (!port) {
    return (
      <div className="flex min-h-[140px] flex-col items-center justify-center gap-1 rounded-[18px] border border-dashed border-foreground/[0.1] p-4 text-center text-[12.5px] text-default-400">
        <Cable size={18} aria-hidden className="mb-1" />
        Point at a port to see what is plugged in.
        <span>Click it to open it here; shift-click more to bond them.</span>
      </div>
    );
  }
  const bond = port.bond_id ? a.bonds.find((b) => b.id === port.bond_id) : undefined;
  const peer = port.peer;
  const addr = peer ? peerAddress(peer) : null;
  const kv = "grid grid-cols-[72px_minmax(0,1fr)] gap-x-2.5 gap-y-1.5 text-[12.5px]";
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-[18px] border border-foreground/[0.08] bg-content1 p-3.5">
      <div className="flex items-center gap-2">
        <h3 className="truncate font-mono text-lg font-semibold">{portName(port, a.kind)}</h3>
        {port.role !== "access" && (
          <Chip mono uppercase>
            {port.role}
          </Chip>
        )}
        <Button size="sm" variant="ghost" isIconOnly aria-label="Close port" className="ml-auto text-default-400" onPress={onClose}>
          <X size={14} />
        </Button>
      </div>
      <div className={kv}>
        <span className="text-default-400">Media</span>
        <span className="font-mono">{[port.media, port.speed].filter(Boolean).join(" · ") || "—"}</span>
        <span className="text-default-400">PoE</span>
        <span>{port.poe ? "yes" : "no"}</span>
      </div>
      {peer ? (
        <div
          className={cn(
            "flex flex-col gap-0.5 rounded-2xl border px-3 py-2.5 font-mono text-[12.5px]",
            peer.kind === "host" ? "border-success/30 bg-success/[0.06]" : "border-appliance/30 bg-appliance/[0.06]"
          )}
        >
          <span className={`font-sans ${eyebrow}`}>Connected to</span>
          <PeerLink peer={peer} className="text-sm" />
          {((addr && addr.kind !== "none") || peer.bond_name) && (
            <span className="text-default-400">
              <PeerAddressView address={addr} />
              {peer.bond_name && ` (${peer.bond_name})`}
            </span>
          )}
        </div>
      ) : (
        <p className="text-[12.5px] text-default-400">Free.</p>
      )}
      <div className="flex flex-wrap gap-2">
        <ReadOnlyTooltip show={!canWrite}>
          <Button variant="outline" size="sm" startContent={<Pencil size={13} />} isDisabled={!canWrite} onPress={onEdit}>
            Edit port
          </Button>
        </ReadOnlyTooltip>
        <ReadOnlyTooltip show={!canWrite}>
          {peer ? (
            <Button variant="outline" size="sm" startContent={<Unplug size={13} />} isDisabled={!canWrite} onPress={onDisconnect}>
              Disconnect
            </Button>
          ) : (
            <Button variant="outline" size="sm" startContent={<Cable size={13} />} isDisabled={!canWrite} onPress={onConnect}>
              Connect
            </Button>
          )}
        </ReadOnlyTooltip>
      </div>
      {bond && (
        <BondBox
          a={a}
          bond={bond}
          current={port.id}
          canWrite={canWrite}
          onSelectPort={onSelectPort}
          onEdit={() => onEditBond(bond)}
          onConnect={() => onConnectBond(bond)}
          onDelete={() => onDeleteBond(bond)}
        />
      )}
    </div>
  );
}

/** Two or more ports picked (shift-click, or "Select ports"): their order is
 *  the bond's member order, the first one the primary of an active-backup. */
export function SelectionInspector({
  a,
  ids,
  canWrite,
  onClear,
  onRemove,
  onBond,
}: {
  a: ApplianceOverview;
  ids: string[];
  canWrite: boolean;
  onClear: () => void;
  onRemove: (portId: string) => void;
  onBond: () => void;
}) {
  const byId = new Map(a.ports.map((p) => [p.id, p]));
  const picked = ids.map((id) => byId.get(id)).filter((p): p is OverviewPort => !!p);
  const bonded = picked.filter((p) => p.bond_id);
  const bondName = (p: OverviewPort) => a.bonds.find((b) => b.id === p.bond_id)?.name ?? "a bond";
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-[18px] border border-foreground/[0.08] bg-content1 p-3.5">
      <div className="flex items-center gap-2">
        <h3 className="text-lg font-semibold">{plural(picked.length, "port")} selected</h3>
        <Button size="sm" variant="ghost" isIconOnly aria-label="Clear the selection" className="ml-auto text-default-400" onPress={onClear}>
          <X size={14} />
        </Button>
      </div>
      <ol className="flex flex-col gap-1 text-[12.5px]">
        {picked.map((p, i) => (
          <li key={p.id} className="flex min-w-0 items-center gap-2">
            <span className="w-4 shrink-0 text-right font-mono text-default-400">{i + 1}</span>
            <span title={portName(p, a.kind)} className="min-w-[58px] max-w-[45%] shrink-0 truncate font-mono">
              {portName(p, a.kind)}
            </span>
            {p.bond_id ? (
              <Chip mono tone="lag">
                {bondName(p)}
              </Chip>
            ) : p.peer ? (
              <PeerLink peer={p.peer} />
            ) : (
              <span className="text-default-400">free</span>
            )}
            <button
              type="button"
              aria-label={`Unselect ${portName(p, a.kind)}`}
              onClick={() => onRemove(p.id)}
              className="ml-auto shrink-0 text-default-400 hover:text-foreground"
            >
              <X size={12} />
            </button>
          </li>
        ))}
      </ol>
      {bonded.length > 0 ? (
        <p className="text-[12.5px] text-warning">
          {bonded.map((p) => `${portName(p, a.kind)} is already in ${bondName(p)}`).join("; ")}. A port is in one bond at most.
        </p>
      ) : (
        <p className="text-[12.5px] text-default-400">In this order: the first is the primary of an active-backup bond.</p>
      )}
      <ReadOnlyTooltip show={!canWrite}>
        <Button
          variant="primary"
          size="sm"
          startContent={<Layers size={13} />}
          isDisabled={!canWrite || bonded.length > 0}
          onPress={onBond}
          className="self-start"
        >
          Bond {plural(picked.length, "port")}
        </Button>
      </ReadOnlyTooltip>
    </div>
  );
}
