import { Link } from "react-router-dom";
import { ArrowLeft, ArrowRight, Pencil, Trash2, Waypoints } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import { SubnetPlace } from "@/components/common/SubnetPlace";
import type { ApplianceOverview, Cluster, HostOverview, Network, Site, Vip } from "@/api/schemas";
import { ApplianceKindIcon, SyncedChip } from "@/components/appliances/parts";
import { ClusterChip } from "@/components/common/ClusterChip";
import { CopyableValue } from "@/components/common/CopyableValue";
import { PublicOf } from "@/components/common/PublicAddressesField";
import { EmptyState } from "@/components/common/EmptyState";
import { NotFound } from "@/components/common/NotFound";
import { FactTile } from "@/components/common/FactTile";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Timestamps } from "@/components/common/Timestamps";
import { MentionsSection } from "@/components/pages/MentionsSection";
import { KindIcon } from "@/components/hosts/parts/HostBits";
import { Button } from "@/components/ui/Button";
import { intToIp, ipToInt } from "@/lib/subnet";
import { cn } from "@/lib/utils";
import { vipRouters } from "@/lib/vips";
import { detailTitle, eyebrow } from "@/components/common/Section";

export interface VipDetailPaneProps {
  vip: Vip | undefined;
  notFound: boolean;
  network: Network | undefined;
  site: Site | undefined;
  cluster: Cluster | undefined;
  rows: HostOverview[];
  appliances: ApplianceOverview[];
  /** Every VIP, for the other VIPs on the same address map. */
  vips: Vip[];
  vipCount: number;
  canWrite: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onBack: () => void;
}

/** The hosts that can hold a VIP: its cluster's members with an address on
 *  the VIP's network. Only facts the overview already carries. */
function vipHolders(vip: Vip, rows: HostOverview[]): { members: number; holders: { host: HostOverview; ip: string }[] } {
  if (!vip.cluster_id) return { members: 0, holders: [] };
  const members = rows.filter((r) => r.cluster?.id === vip.cluster_id);
  const holders = members.flatMap((host) => {
    const iface = host.interfaces.find((i) => i.network?.id === vip.network_id && i.ip);
    return iface?.ip ? [{ host, ip: iface.ip }] : [];
  });
  holders.sort((a, b) => ipToInt(a.ip) - ipToInt(b.ip));
  return { members: members.length, holders };
}

type Cell = "vip" | "holder" | "other" | "gateway" | "reserved" | "";

/** The network's 64-address blocks that hold the VIP or one of the hosts or
 *  routers that can hold it, in address order, coloured the way the Networks address
 *  map colours them: the holders are on the map wherever they sit. */
function AddressStrip({ vip, network, holders, holdersLabel, vips }: { vip: Vip; network: Network; holders: string[]; holdersLabel: string; vips: Vip[] }) {
  const { t } = useTranslation("vips");
  const [base, prefix] = network.subnet.split("/");
  const start = ipToInt(base);
  const size = 2 ** (32 - Number(prefix));
  const own = ipToInt(vip.ip);
  const holderSet = new Set(holders.map(ipToInt));
  const blockOf = (n: number) => Math.min(start + Math.floor((n - start) / 64) * 64, start + Math.max(size - 64, 0));
  const blocks = [...new Set([own, ...holderSet].map(blockOf))].sort((a, b) => a - b);
  const len = Math.min(64, size);
  const others = new Set(vips.filter((v) => v.network_id === network.id && v.id !== vip.id).map((v) => ipToInt(v.ip)));
  const gateway = network.gateway ? ipToInt(network.gateway) : null;
  const cell = (n: number): Cell =>
    n === own ? "vip" : holderSet.has(n) ? "holder" : others.has(n) ? "other" : n === gateway ? "gateway" : n === start || n === start + size - 1 ? "reserved" : "";
  const tone: Record<Cell, string> = {
    vip: "bg-vip ring-2 ring-vip/35",
    holder: "bg-success",
    other: "bg-vip/55 dark:bg-vip/35",
    gateway: "ring-1 ring-inset ring-foreground",
    reserved: "bg-default-400 dark:bg-default-400/55",
    "": "bg-foreground/[0.05]",
  };
  return (
    <div className="flex flex-col gap-2.5 rounded-2xl border border-foreground/[0.06] bg-content1/60 p-3.5">
      {blocks.map((block) => (
        <div key={block} className="flex flex-col gap-1">
          {blocks.length > 1 && <span className="font-mono text-[10px] text-default-400">{intToIp(block)}</span>}
          <div className="grid grid-cols-16 gap-[3px] @xl:grid-cols-32">
            {Array.from({ length: len }, (_, i) => block + i).map((n) => (
              <span key={n} title={intToIp(n)} className={cn("h-3 rounded-[3px]", tone[cell(n)])} />
            ))}
          </div>
        </div>
      ))}
      <div className="flex flex-wrap gap-x-3.5 gap-y-1 text-[11px] text-default-400">
        {[
          ["bg-vip", t("detail.legend.this")],
          ["bg-success", holdersLabel],
          ["bg-vip/55 dark:bg-vip/35", t("detail.legend.others")],
          ["ring-1 ring-inset ring-foreground", t("detail.legend.gateway")],
          ["bg-default-400 dark:bg-default-400/55", t("detail.legend.reserved")],
        ].map(([cls, label]) => (
          <span key={label} className="inline-flex items-center gap-1.5">
            <span aria-hidden className={cn("h-2.5 w-2.5 rounded-[3px]", cls)} />
            {label}
          </span>
        ))}
      </div>
    </div>
  );
}

/** The selected VIP, answer-first: the address, where it lives, who holds it. */
export default function VipDetailPane(p: VipDetailPaneProps) {
  const { t } = useTranslation(["vips", "common"]);
  if (!p.vip) {
    const icon = <Waypoints size={22} aria-hidden />;
    return p.notFound ? (
      <NotFound
        icon={icon}
        iconClassName="text-vip"
        what={t("vip")}
        back={{ onClick: p.onBack, label: t("common:entities.vips") }}
      />
    ) : (
      <EmptyState
        icon={icon}
        iconClassName="text-vip"
        title={t("detail.select")}
        description={t("count", { count: p.vipCount })}
      />
    );
  }

  const vip = p.vip;
  const { members, holders } = vipHolders(vip, p.rows);
  const routers = vipRouters(vip, p.network, p.appliances);

  return (
    <div className="@container min-h-0 flex-1 overflow-y-auto">
      <header className="flex flex-wrap items-start gap-4 border-b border-foreground/[0.06] px-4 pb-4 pt-5 sm:px-6">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <button type="button" onClick={p.onBack} aria-label={t("detail.back")} className="text-default-400 hover:text-foreground md:hidden">
              <ArrowLeft size={20} />
            </button>
            {/* The address copies itself, glyph after it (#205). */}
            <div className="flex min-w-0 flex-wrap items-center gap-x-2">
              <h2 className={detailTitle}>
                <CopyableValue value={vip.ip} kind="IP" glyphSize={15} wrap className="text-vip hover:text-vip" />
              </h2>
              <PublicOf ip={vip.ip} addresses={vip.public_addresses} copy className="text-sm" />
              {vip.external_source && <SyncedChip source={vip.external_source} />}
            </div>
          </div>
          <p className="mt-1.5 text-sm text-default-500">
            <span className="font-mono text-foreground">{vip.hostname}</span>
            {vip.description ? <span className="text-default-400"> · {vip.description}</span> : null}
          </p>
        </div>
        <div className="flex gap-2 max-sm:w-full">
          <ReadOnlyTooltip show={!p.canWrite}>
            <Button variant="outline" size="sm" startContent={<Pencil size={13} />} isDisabled={!p.canWrite} onPress={p.onEdit}>
              {t("common:actions.edit")}
            </Button>
          </ReadOnlyTooltip>
          <ReadOnlyTooltip show={!p.canWrite}>
            <Button variant="danger-soft" size="sm" startContent={<Trash2 size={13} />} isDisabled={!p.canWrite} onPress={p.onDelete}>
              {t("common:actions.delete")}
            </Button>
          </ReadOnlyTooltip>
        </div>
      </header>

      <div className="grid grid-cols-2 gap-3 border-b border-foreground/[0.06] px-4 py-4 sm:px-6 @3xl:grid-cols-4">
        <FactTile
          label={t("common:fields.network")}
          sub={
            p.network
              ? [p.network.description, p.network.vlan != null ? t("vlan", { vlan: p.network.vlan }) : null]
                  .filter(Boolean)
                  .join(" · ") || "—"
              : "—"
          }
        >
          {p.network ? (
            <Link to={`/networks/${p.network.id}`} className="text-link hover:underline">
              {p.network.subnet}
              <SubnetPlace id={p.network.id} siteShown />
            </Link>
          ) : (
            "—"
          )}
        </FactTile>
        <FactTile label={t("common:fields.site")} sub={t("detail.fromNetwork")} empty={p.site ? undefined : t("detail.noSite")}>
          {p.site ? (
            <Link to={`/sites/${p.site.id}`} className="font-sans hover:underline">
              {p.site.name}
            </Link>
          ) : (
            "—"
          )}
        </FactTile>
        {p.cluster ? (
          <FactTile label={t("common:fields.cluster")} sub={t("detail.canHold", { count: holders.length })}>
            <Link to={`/clusters/${p.cluster.id}`} className="hover:underline">
              {p.cluster.name}
            </Link>
          </FactTile>
        ) : (
          <FactTile label={t(routers.length ? "detail.routers" : "detail.heldBy")} empty={routers.length ? undefined : t("detail.notRecorded")}>
            {routers.map(({ router }) => router.name).join(", ")}
          </FactTile>
        )}
        <FactTile label={t("common:fields.mac")} sub={vip.mac ? t("detail.recorded") : t("detail.noneRecorded")}>
          {vip.mac ?? "—"}
        </FactTile>
      </div>

      <section className="border-b border-foreground/[0.06] px-4 py-5 sm:px-6">
        <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
          <h3 className={eyebrow}>{t("detail.heldBy")}</h3>
          {p.cluster && p.network && (
            <span className="ml-auto text-xs text-default-400">
              {t("detail.membersOf", { cluster: p.cluster.name, subnet: p.network.subnet })}
            </span>
          )}
          {routers.length > 1 && <span className="ml-auto text-xs text-default-400">{t("detail.activeUnknown")}</span>}
        </div>
        <div className="overflow-hidden rounded-2xl border border-foreground/[0.06]">
          {routers.length > 0 ? (
            routers.map(({ router, ip }) => (
              <div key={router.id} className="flex items-center gap-3 border-t border-foreground/[0.06] px-3.5 py-2.5 text-[13px] first:border-t-0">
                <ApplianceKindIcon kind={router.kind} size={14} />
                <Link to={`/appliances/${router.id}`} className="font-mono hover:text-link">
                  {router.name}
                </Link>
                <span className="text-xs text-default-400">{t(`detail.hostKinds.${router.virtual ? "virtual" : "physical"}`)}</span>
                <span className="ml-auto font-mono text-xs text-default-500">{ip}</span>
              </div>
            ))
          ) : !p.cluster ? (
            <p className="px-3.5 py-3 text-[13px] text-default-400">{t("detail.notRecordedLong")}</p>
          ) : holders.length === 0 ? (
            <p className="px-3.5 py-3 text-[13px] text-default-400">
              <Trans t={t} i18nKey="detail.noMember" components={{ chip: <ClusterChip cluster={p.cluster} /> }} />
            </p>
          ) : (
            holders.map(({ host, ip }) => (
              <div key={host.id} className="flex items-center gap-3 border-t border-foreground/[0.06] px-3.5 py-2.5 text-[13px] first:border-t-0">
                <KindIcon kind={host.kind} size={14} />
                <Link to={`/hosts/${host.id}`} className="font-mono hover:text-link">
                  {host.hostname}
                </Link>
                <span className="text-xs text-default-400">{t(`detail.hostKinds.${host.kind}`)}</span>
                <span className="ml-auto font-mono text-xs text-default-500">{ip}</span>
              </div>
            ))
          )}
        </div>
        {p.cluster && members > holders.length && (
          <p className="mt-2 text-xs text-default-400">
            {t("detail.othersNoAddress", { count: members - holders.length, cluster: p.cluster.name })}
          </p>
        )}
      </section>

      {p.network && (
        <section className="border-b border-foreground/[0.06] px-4 py-5 sm:px-6">
          <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
            <h3 className={eyebrow}>{t("detail.onMap")}</h3>
            <Link to={`/networks/${p.network.id}`} className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-link hover:underline">
              {t("detail.openInNetworks")} <ArrowRight size={12} aria-hidden />
            </Link>
          </div>
          <AddressStrip vip={vip} network={p.network} holders={(routers.length ? routers : holders).map((h) => h.ip)} holdersLabel={t(routers.length ? "detail.legend.routers" : "detail.legend.holders")} vips={p.vips} />
        </section>
      )}

      <MentionsSection plain link={{ kind: "vip", id: vip.id }} className="border-b border-foreground/[0.06] px-4 py-5 sm:px-6" />

      <Timestamps id={vip.id} created={vip.created_at} updated={vip.updated_at} className="px-4 py-4 sm:px-6" />
    </div>
  );
}
