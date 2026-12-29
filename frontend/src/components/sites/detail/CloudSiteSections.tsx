import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Plus } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";

import { useSubnetPlace } from "@/lib/useSubnetLabel";
import { listHostsOverview } from "@/api/endpoints/hosts";
import { listWifis } from "@/api/endpoints/wifis";
import type { HostOverview, Network, NetworkAppliance, Site, SiteOverview } from "@/api/schemas";
import { useTenant } from "@/auth/TenantContext";
import { ApplianceFormModal } from "@/components/appliances/ApplianceFormModal";
import { KIND_ICON, KIND_LABEL, KIND_ORDER } from "@/components/appliances/parts";
import { ClusterChip } from "@/components/common/ClusterChip";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Section } from "@/components/common/Section";
import { Button } from "@/components/ui/Button";
import { locale } from "@/i18n";
import { OpenInLink } from "./parts";
import { addressContains } from "@/lib/publicAddresses";

/** The sections only a cloud site has (#717): what the provider runs, and
 *  the machines, which have no front panel or cable to be shown with. */

function useHostsHere(siteId: string): HostOverview[] {
  const hosts = useQuery({ queryKey: ["hosts", "overview"], queryFn: listHostsOverview });
  return (hosts.data ?? []).filter((h) => h.site_id === siteId);
}

export function CloudNetworkSection({
  site,
  overview,
  appliances,
  sites,
  networks,
}: {
  site: Site;
  overview: SiteOverview;
  appliances: NetworkAppliance[];
  sites: Site[];
  networks: Network[];
}) {
  const { t } = useTranslation(["sites", "appliances"]);
  const subnetPlace = useSubnetPlace();
  const { canWrite } = useTenant();
  const [adding, setAdding] = useState(false);
  const wifis = useQuery({ queryKey: ["wifis"], queryFn: listWifis, enabled: adding });
  const hosts = useHostsHere(site.id);
  const list = new Intl.ListFormat(locale(), { type: "conjunction" });
  const here = appliances
    .filter((a) => a.site_id === site.id)
    .sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.name.localeCompare(b.name, locale(), { numeric: true }));

  const does = (a: NetworkAppliance): string => {
    if (a.kind === "vnet") {
      const subnets = overview.subnets.filter((s) => s.cloud_network?.id === a.id);
      const ids = new Set(subnets.map((s) => s.id));
      const machines = hosts.filter((h) => h.interfaces.some((i) => i.network && ids.has(i.network.id))).length;
      return list.format([t("cloudPage.subnetCount", { count: subnets.length }), t("cloudPage.machineCount", { count: machines })]);
    }
    const ways = [...new Set(overview.subnets.filter((s) => s.way_out?.id === a.id).map((s) => s.subnet))];
    const tunnels = overview.vpns
      .filter((v) => a.kind === "vpngw" && (a.public_addresses ?? []).some((x) => addressContains(x, v.local_ip)))
      .map((v) => sites.find((s) => s.id === v.peer_site_id)?.name)
      .filter((n): n is string => !!n);
    const parts: string[] = [];
    if (ways.length) parts.push(t("cloudPage.wayOutOf", { subnets: list.format(ways) }));
    if (tunnels.length) parts.push(t("cloudPage.tunnelTo", { site: list.format(tunnels) }));
    if (a.kind === "lb") {
      for (const x of a.addresses) {
        const n = networks.find((n) => n.id === x.network_id);
        const subnet = n && [n.subnet, subnetPlace(n, true)].filter(Boolean).join(" · ");
        parts.push(t("cloudPage.inside", { ip: x.ip, subnet }));
      }
    }
    return parts.join(" · ");
  };

  return (
    <Section
      title={t("cloudPage.network")}
      className="@container mb-[18px]"
      right={
        <ReadOnlyTooltip show={!canWrite}>
          <Button size="sm" variant="outline" isDisabled={!canWrite} onPress={() => setAdding(true)} startContent={<Plus size={13} />}>
            {t("cloudPage.addComponent")}
          </Button>
        </ReadOnlyTooltip>
      }
    >
      <p className="mb-2 text-xs text-default-400">{here.length ? t("cloudPage.networkHint") : t("cloudPage.networkEmpty")}</p>
      {here.map((a) => {
        const Icon = KIND_ICON[a.kind];
        const address = a.kind === "vnet" ? (a.ranges ?? []).join(", ") : (a.public_addresses ?? []).join(", ");
        return (
          <Link
            key={a.id}
            to={`/appliances/${a.id}`}
            className="group grid grid-cols-[minmax(0,1fr)_1rem] items-center gap-x-3 gap-y-1 border-t border-foreground/[0.06] py-2 text-[12.5px] @3xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.4fr)_1rem]"
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <Icon size={16} aria-hidden className="shrink-0 text-appliance" />
              <span className="flex min-w-0 flex-col">
                <span className="truncate font-mono font-medium group-hover:text-link">{a.name}</span>
                <span className="text-[11px] text-default-400">{a.kind === "router" ? t("appliances:cloud.virtualRouter") : KIND_LABEL[a.kind]}</span>
              </span>
            </span>
            <span className="col-start-1 min-w-0 break-words font-mono tabular-nums @3xl:col-start-auto">{address}</span>
            <span className="col-start-1 min-w-0 text-default-500 @3xl:col-start-auto">{does(a)}</span>
            <ChevronRight size={14} aria-hidden className="col-start-2 row-start-1 text-default-400 @3xl:col-start-auto @3xl:row-start-auto" />
          </Link>
        );
      })}
      {adding && (
        <ApplianceFormModal
          isOpen
          onClose={() => setAdding(false)}
          sites={sites}
          networks={networks}
          wifis={wifis.data ?? []}
          defaultSiteId={site.id}
        />
      )}
    </Section>
  );
}

export function CloudMachinesSection({ siteId, overview }: { siteId: string; overview: SiteOverview }) {
  const { t } = useTranslation(["sites", "common"]);
  const hosts = useHostsHere(siteId).sort((a, b) => a.hostname.localeCompare(b.hostname, locale(), { numeric: true }));
  if (hosts.length === 0 && overview.clusters.length === 0) return null;
  return (
    <Section
      title={t("cloudPage.machines")}
      className="@container mb-[18px]"
      right={<OpenInLink to={`/hosts?site=${siteId}`}>{t("livesHere.openHosts")}</OpenInLink>}
    >
      {overview.clusters.length > 0 && (
        <div className="mb-3 flex flex-wrap gap-1.5">
          {overview.clusters.map((c) => (
            <Link key={c.id} to={`/clusters/${c.id}`} className="rounded-full hover:opacity-80">
              <ClusterChip cluster={c} />
            </Link>
          ))}
        </div>
      )}
      <ul className="grid grid-cols-2 gap-3 @xl:grid-cols-3 @3xl:grid-cols-5">
        {hosts.map((h) => (
          <li key={h.id} className="min-w-0 border-t-2 border-primary/50 pt-2">
            <Link to={`/hosts/${h.id}`} className="block hover:text-link">
              <span className="block truncate font-mono text-[12.5px] font-medium">{h.hostname}</span>
              <span className="block truncate font-mono text-[11px] text-default-400">{h.interfaces.find((i) => i.ip)?.ip}</span>
            </Link>
          </li>
        ))}
      </ul>
    </Section>
  );
}
