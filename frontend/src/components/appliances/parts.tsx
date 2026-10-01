import { Network as NetworkIcon, RefreshCw, Router, Wifi } from "lucide-react";

import type { ApplianceKind } from "@/api/schemas";
import { cn } from "@/lib/utils";

export const KIND_LABEL: Record<ApplianceKind, string> = { router: "Router", switch: "Switch", ap: "AP" };
const KIND_ICON = { router: Router, switch: NetworkIcon, ap: Wifi } as const;
export const KIND_PLURAL: Record<ApplianceKind, string> = { router: "Routers", switch: "Switches", ap: "APs" };
export const KIND_ORDER: ApplianceKind[] = ["router", "switch", "ap"];

/** The kind's icon in the appliance colour (categorical, never the accent). */
export function ApplianceKindIcon({ kind, size = 16, className }: { kind: ApplianceKind; size?: number; className?: string }) {
  const Icon = KIND_ICON[kind];
  return <Icon size={size} aria-hidden className={cn("shrink-0 text-appliance", className)} />;
}

export function KindChip({ kind }: { kind: ApplianceKind }) {
  return (
    <span className="inline-flex h-5 shrink-0 items-center rounded-full border border-foreground/[0.1] px-2 font-mono text-[10px] font-medium uppercase tracking-wider text-default-500">
      {KIND_LABEL[kind]}
    </span>
  );
}

/** Mirrored from an integration (`external_source`): edits there win. */
export function SyncedChip({ source }: { source: string }) {
  return (
    <span
      title={`Synced from ${source}`}
      className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full border border-dashed border-foreground/20 px-2 font-mono text-[10.5px] text-default-400"
    >
      <RefreshCw size={10} aria-hidden />
      {source}
    </span>
  );
}
