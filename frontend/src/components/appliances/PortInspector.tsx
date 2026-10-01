import { Link } from "react-router-dom";
import { Cable, Pencil, Unplug, X } from "lucide-react";

import type { ApplianceOverview, OverviewPort } from "@/api/schemas";
import { ApplianceKindIcon, PeerAddressView } from "@/components/appliances/parts";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { KindIcon } from "@/components/hosts/parts/HostBits";
import { Button } from "@/components/ui/Button";
import { peerAddress, peerLabel } from "@/lib/appliances";
import { portName } from "@/lib/ports";

/** The selected port: what it is, its LAG, and what is on the other end. */
export function PortInspector({
  a,
  port,
  canWrite,
  onClose,
  onEdit,
  onConnect,
  onDisconnect,
}: {
  a: ApplianceOverview;
  port: OverviewPort | null;
  canWrite: boolean;
  onClose: () => void;
  onEdit: () => void;
  onConnect: () => void;
  onDisconnect: () => void;
}) {
  if (!port) {
    return (
      <div className="flex min-h-[140px] flex-col items-center justify-center gap-1 rounded-[18px] border border-dashed border-foreground/[0.1] p-4 text-center text-[12.5px] text-default-400">
        <Cable size={18} aria-hidden className="mb-1" />
        Point at a port to see what is plugged in.
        <span>Click it to open it here.</span>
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
        <h3 className="truncate font-mono text-lg font-semibold">{portName(port, a.kind, { withLabel: true })}</h3>
        {port.role !== "access" && (
          <span className="inline-flex h-5 shrink-0 items-center rounded-full border border-foreground/[0.1] px-2 font-mono text-[10px] uppercase tracking-wider text-default-500">
            {port.role}
          </span>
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
        {bond && (
          <>
            <span className="text-default-400">LAG</span>
            <span className="font-mono text-cyan-400">
              {bond.name} · {bond.mode}
            </span>
          </>
        )}
      </div>
      {peer ? (
        <div className="flex flex-col gap-0.5 rounded-2xl border border-success/30 bg-success/[0.06] px-3 py-2.5 font-mono text-[12.5px]">
          <span className="font-sans text-[10px] font-medium uppercase tracking-[0.16em] text-default-400">Connected to</span>
          <Link
            to={peer.kind === "host" ? `/hosts/${peer.host_id}` : `/appliances/${peer.appliance_id}`}
            className="flex items-center gap-1.5 text-sm text-foreground hover:text-primary-300"
          >
            {peer.kind === "host" ? (
              peer.host_kind && <KindIcon kind={peer.host_kind} size={13} className="text-default-400" />
            ) : (
              peer.appliance_kind && <ApplianceKindIcon kind={peer.appliance_kind} size={13} />
            )}
            {peerLabel(peer)}
          </Link>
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
    </div>
  );
}
