import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";

import type { HostOverview } from "@/api/schemas";
import { BackLink } from "@/components/common/BackLink";
import { FactTile } from "@/components/common/FactTile";
import { hasAddress } from "@/lib/gaps";

export interface HostSplitDetailProps {
  /** The pick's name: a site, a cluster (mono), a role group, "All hosts". */
  title: ReactNode;
  /** Where the pick sits ("site-a"), muted under the title. */
  context?: ReactNode;
  /** The pick's own page ("Open site"), when it has one. */
  open?: { to: string; label: string };
  rows: HostOverview[];
  onBack: () => void;
  /** The table of `rows`. */
  children: ReactNode;
}

/**
 * The Split view's detail pane (#260): the pick's name, four counts over its
 * hosts — what is recorded, never a state — and the Flat view's table.
 */
export function HostSplitDetail({ title, context, open, rows, onBack, children }: HostSplitDetailProps) {
  const { t } = useTranslation(["hosts", "common"]);
  const vms = rows.filter((r) => r.kind === "virtual").length;
  const networks = new Set(rows.flatMap((r) => r.interfaces.flatMap((i) => (i.network ? [i.network.id] : [])))).size;
  const dhcp = rows.filter((r) => r.interfaces.some((i) => i.addressing === "dhcp")).length;
  const noAddress = rows.filter((r) => !hasAddress(r)).length;

  return (
    <div className="flex flex-col gap-4 px-4 py-5 md:px-5">
      <BackLink onClick={onBack} label={t("common:entities.hosts")} className="md:hidden" />
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="min-w-0 text-xl font-semibold tracking-tight">{title}</h2>
        {context != null && <span className="text-sm text-default-400">{context}</span>}
        {open && (
          <Link to={open.to} className="ml-auto inline-flex items-center gap-1 text-sm font-medium text-link hover:underline">
            {open.label} <ArrowRight size={14} aria-hidden />
          </Link>
        )}
      </header>
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <FactTile
          label={t("common:entities.hosts")}
          sub={`${t("split.detail.physical", { count: rows.length - vms })} · ${t("common:counts.vms", { count: vms })}`}
        >
          {rows.length}
        </FactTile>
        <FactTile label={t("common:entities.networks")} sub={t("split.detail.networksSub")}>
          {networks}
        </FactTile>
        <FactTile label="DHCP" sub={t("split.detail.dhcpSub")}>
          {dhcp}
        </FactTile>
        <FactTile label={t("split.detail.noAddress")} sub={t("split.detail.noAddressSub")}>
          {noAddress}
        </FactTile>
      </div>
      {children}
    </div>
  );
}
