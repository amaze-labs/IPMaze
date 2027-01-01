import { Network as NetworkIcon, RefreshCw, Router, Wifi, ArrowUpFromLine, Cloud, Globe, ShieldCheck, Split } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { ApplianceKind } from "@/api/schemas";
import type { PeerAddress } from "@/lib/appliances";
import { Chip } from "@/components/common/Chip";
import { HiddenEnd } from "@/components/common/HiddenEnd";
import i18n from "@/i18n";
import { cn } from "@/lib/utils";

export const KIND_LABEL: Record<ApplianceKind, string> = {
  get router() { return i18n.t("appliances:kind.router"); },
  get switch() { return i18n.t("appliances:kind.switch"); },
  get ap() { return i18n.t("appliances:kind.ap"); },
  get vnet() { return i18n.t("appliances:kind.vnet"); },
  get igw() { return i18n.t("appliances:kind.igw"); },
  get natgw() { return i18n.t("appliances:kind.natgw"); },
  get vpngw() { return i18n.t("appliances:kind.vpngw"); },
  get lb() { return i18n.t("appliances:kind.lb"); },
};
export const KIND_ICON = {
  router: Router,
  switch: NetworkIcon,
  ap: Wifi,
  vnet: Cloud,
  igw: Globe,
  natgw: ArrowUpFromLine,
  vpngw: ShieldCheck,
  lb: Split,
} as const;
export const KIND_PLURAL: Record<ApplianceKind, string> = {
  get router() { return i18n.t("appliances:kindPlural.router"); },
  get switch() { return i18n.t("appliances:kindPlural.switch"); },
  get ap() { return i18n.t("appliances:kindPlural.ap"); },
  get vnet() { return i18n.t("appliances:kindPlural.vnet"); },
  get igw() { return i18n.t("appliances:kindPlural.igw"); },
  get natgw() { return i18n.t("appliances:kindPlural.natgw"); },
  get vpngw() { return i18n.t("appliances:kindPlural.vpngw"); },
  get lb() { return i18n.t("appliances:kindPlural.lb"); },
};
export const KIND_ORDER: ApplianceKind[] = ["router", "switch", "ap", "vnet", "igw", "natgw", "vpngw", "lb"];

/** The kind's icon in the appliance colour (categorical, never the accent). */
export function ApplianceKindIcon({ kind, size = 16, className }: { kind: ApplianceKind; size?: number; className?: string }) {
  const Icon = KIND_ICON[kind];
  return <Icon size={size} aria-hidden className={cn("shrink-0 text-appliance", className)} />;
}

export function KindChip({ kind }: { kind: ApplianceKind }) {
  useTranslation("appliances");
  return (
    <Chip mono uppercase>
      {KIND_LABEL[kind]}
    </Chip>
  );
}

/** Mirrored from an integration (`external_source`): edits there win. */
export function SyncedChip({ source }: { source: string }) {
  const { t } = useTranslation("appliances");
  return (
    <Chip mono dashed tone="muted" className="border-foreground/20" title={t("syncedFrom", { source })}>
      <RefreshCw size={10} aria-hidden />
      {source}
    </Chip>
  );
}

/** A cabled host's address, as `peerAddress` reads it: the IP, a muted `DHCP`
 *  tag (a real address the DHCP server owns, #176), or — only where a column
 *  needs it, `showNone` — a muted dash for "no address by design". */
export function PeerAddressView({ address, showNone = false }: { address: PeerAddress | null; showNone?: boolean }) {
  const { t } = useTranslation("appliances");
  if (!address) return null;
  if (address.kind === "static") return <span className="font-mono tabular-nums">{address.ip}</span>;
  if (address.kind === "hidden") return <HiddenEnd className="font-sans text-xs" />;
  if (address.kind === "dhcp") {
    return (
      <span
        title={t("address.dhcp")}
        className="inline-flex h-[18px] items-center rounded-full border border-foreground/[0.1] px-1.5 align-middle font-mono text-[10px] uppercase tracking-wider text-default-500"
      >
        DHCP
      </span>
    );
  }
  return showNone ? (
    <span title={t("address.none")} className="text-default-400/60">
      —
    </span>
  ) : null;
}
