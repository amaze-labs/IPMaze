import { Network as NetworkIcon, RefreshCw, Router, Wifi } from "lucide-react";

import type { ApplianceKind } from "@/api/schemas";
import type { PeerAddress } from "@/lib/appliances";
import { Chip } from "@/components/common/Chip";
import { cn } from "@/lib/utils";

export const KIND_LABEL: Record<ApplianceKind, string> = { router: "Router", switch: "Switch", ap: "AP" };
export const KIND_ICON = { router: Router, switch: NetworkIcon, ap: Wifi } as const;
export const KIND_PLURAL: Record<ApplianceKind, string> = { router: "Routers", switch: "Switches", ap: "APs" };
export const KIND_ORDER: ApplianceKind[] = ["router", "switch", "ap"];

/** The kind's icon in the appliance colour (categorical, never the accent). */
export function ApplianceKindIcon({ kind, size = 16, className }: { kind: ApplianceKind; size?: number; className?: string }) {
  const Icon = KIND_ICON[kind];
  return <Icon size={size} aria-hidden className={cn("shrink-0 text-appliance", className)} />;
}

export function KindChip({ kind }: { kind: ApplianceKind }) {
  return (
    <Chip mono uppercase>
      {KIND_LABEL[kind]}
    </Chip>
  );
}

/** Mirrored from an integration (`external_source`): edits there win. */
export function SyncedChip({ source }: { source: string }) {
  return (
    <Chip mono dashed tone="muted" className="border-foreground/20" title={`Synced from ${source}`}>
      <RefreshCw size={10} aria-hidden />
      {source}
    </Chip>
  );
}

/** A cabled host's address, as `peerAddress` reads it: the IP, a muted `DHCP`
 *  tag (a real address the DHCP server owns, #176), or — only where a column
 *  needs it, `showNone` — a muted dash for "no address by design". */
export function PeerAddressView({ address, showNone = false }: { address: PeerAddress | null; showNone?: boolean }) {
  if (!address) return null;
  if (address.kind === "static") return <span className="font-mono tabular-nums">{address.ip}</span>;
  if (address.kind === "dhcp") {
    return (
      <span
        title="Address assigned by DHCP"
        className="inline-flex h-[18px] items-center rounded-full border border-foreground/[0.1] px-1.5 align-middle font-mono text-[10px] uppercase tracking-wider text-default-500"
      >
        DHCP
      </span>
    );
  }
  return showNone ? (
    <span title="No address" className="text-default-400/60">
      —
    </span>
  ) : null;
}
