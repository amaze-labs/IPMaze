/**
 * Gaps (#241): what the inventory records only halfway, read off the read
 * models the other pages already hold. Never health: nothing here says a
 * device is up or wrong on the network, only what its record is missing.
 *
 * Every check is ONE place: the page lists them, the Home counts the
 * objects they name.
 */
import { hides } from "@/lib/hidden";
import { endHidden } from "@/lib/hostConnections";
import type { ApplianceOverview, HostOverview, Wifi, WifiOverview } from "@/api/schemas";
import i18n, { locale } from "@/i18n";
import { isCloudKind } from "@/lib/cloud";
import { applianceIp } from "@/lib/appliances";
import { nodesHidden } from "@/lib/hostTree";

export interface GapItem {
  /** Unique within its check (a React key). */
  key: string;
  name: string;
  href: string;
  /** What is missing, in a few words. */
  detail: string;
  /** Other objects the entry names (the hosts sharing a MAC). */
  also?: { name: string; href: string }[];
}

export interface GapCheck {
  id: string;
  title: string;
  /** Why it matters, one line under the title. */
  why: string;
  kind: "host" | "appliance" | "wifi";
  /** The section's count, with what one entry is: "3 hosts". */
  count: (n: number) => string;
  items: GapItem[];
}

const hostHref = (h: HostOverview) => `/hosts/${h.id}`;
const byName = (a: GapItem, b: GapItem) => a.name.localeCompare(b.name, locale(), { numeric: true, sensitivity: "base" });

function hostNoSite(h: HostOverview): string | null {
  if (h.site_id) return null;
  // A mesh VPN's range (#343) has no site (the overview's `site_id` is null
  // for it) and never votes: it is ignored here, as `derive_host_sites` does.
  const nets = h.interfaces.flatMap((i) => (i.network ? [i.network] : []));
  const sites = new Set(nets.flatMap((n) => (n.site_id ? [n.site_id] : [])));
  if (sites.size === 0) {
    return nets.length ? i18n.t("gaps:detail.onlyOverlay") : i18n.t("gaps:detail.noNetworkInterface");
  }
  // One site and still no Site: the only network it votes with is a legacy
  // overlay link's, which never votes (`derive_host_sites`).
  if (sites.size === 1) return i18n.t("gaps:detail.onlyOverlay");
  return i18n.t("gaps:detail.networksAtSites", { count: sites.size });
}

/** A host has an address: a static IP or a DHCP interface. The one rule the
 *  "Hosts with no address" check and the Hosts split view's count share. */
export const hasAddress = (h: HostOverview) => h.interfaces.some((i) => i.ip || i.addressing === "dhcp" || i.public_addresses?.length || hides(i, "ip"));

/** The ids of the cloud sites (#528) in a site list. */
export const cloudSiteIds = (sites: { id: string; cloud?: boolean }[] | undefined): ReadonlySet<string> =>
  new Set((sites ?? []).filter((s) => s.cloud).map((s) => s.id));

export function computeGaps(
  hosts: HostOverview[],
  appliances: ApplianceOverview[],
  wifis: Wifi[],
  wifiOverview: WifiOverview[],
  /** Cloud sites (#528): their VMs and virtual appliances have no node, their servers no cable. */
  cloud: ReadonlySet<string> = new Set()
): GapCheck[] {
  const atCloud = (x: { site_id?: string | null }) => !!x.site_id && cloud.has(x.site_id);
  const reach = new Map(wifiOverview.map((o) => [o.wifi_id, o.sites.length]));
  const hostItems = (pick: (h: HostOverview) => string | null) =>
    hosts
      .flatMap((h) => {
        const detail = pick(h);
        return detail ? [{ key: h.id, name: h.hostname, href: hostHref(h), detail }] : [];
      })
      .sort(byName);

  // The same MAC on DIFFERENT hosts. Within one host it is normal: a bond
  // or a bridge reuses a NIC's address.
  const macHosts = new Map<string, Map<string, HostOverview>>();
  for (const h of hosts)
    for (const i of h.interfaces)
      if (i.mac) {
        const m = macHosts.get(i.mac) ?? new Map<string, HostOverview>();
        m.set(h.id, h);
        macHosts.set(i.mac, m);
      }
  const sharedMacs: GapItem[] = [...macHosts]
    .filter(([, owners]) => owners.size > 1)
    .map(([mac, owners]) => {
      const [first, ...rest] = [...owners.values()].sort((a, b) => a.hostname.localeCompare(b.hostname, locale()));
      return {
        key: mac,
        name: first.hostname,
        href: hostHref(first),
        detail: mac,
        also: rest.map((h) => ({ name: h.hostname, href: hostHref(h) })),
      };
    })
    .sort(byName);

  return [
    {
      id: "host-site",
      title: i18n.t("gaps:checks.hostSite.title"),
      why: i18n.t("gaps:checks.hostSite.why"),
      kind: "host",
      count: (count) => i18n.t("common:counts.hosts", { count }),
      items: hostItems(hostNoSite),
    },
    {
      id: "vm-placement",
      title: i18n.t("gaps:checks.vmPlacement.title"),
      why: i18n.t("gaps:checks.vmPlacement.why"),
      kind: "host",
      count: (count) => i18n.t("common:counts.vms", { count }),
      items: hostItems((h) =>
        h.kind === "virtual" && h.parent_host_ids.length === 0 && !nodesHidden(h) && !atCloud(h) ? i18n.t("gaps:detail.noEligibleNode") : null
      ),
    },
    {
      id: "static-no-ip",
      title: i18n.t("gaps:checks.staticNoIp.title"),
      why: i18n.t("gaps:checks.staticNoIp.why"),
      kind: "host",
      count: (count) => i18n.t("common:counts.hosts", { count }),
      items: hostItems((h) => {
        const names = h.interfaces.filter((i) => i.addressing === "static" && !i.ip && !hides(i, "ip")).map((i) => i.label);
        return names.length ? names.join(", ") : null;
      }),
    },
    {
      id: "host-no-address",
      title: i18n.t("gaps:checks.hostNoAddress.title"),
      why: i18n.t("gaps:checks.hostNoAddress.why"),
      kind: "host",
      count: (count) => i18n.t("common:counts.hosts", { count }),
      items: hostItems((h) =>
        hasAddress(h)
          ? null
          : h.interfaces.length === 0
            ? i18n.t("gaps:detail.noInterfaces")
            : i18n.t("gaps:detail.noIpNoDhcp")
      ),
    },
    {
      id: "physical-unconnected",
      title: i18n.t("gaps:checks.physicalUnconnected.title"),
      why: i18n.t("gaps:checks.physicalUnconnected.why"),
      kind: "host",
      count: (count) => i18n.t("common:counts.hosts", { count }),
      items: hostItems((h) =>
        h.kind === "physical" && !atCloud(h) && !h.interfaces.some((i) => i.cabled_to || i.wifi || i.uplink || endHidden(i))
          ? h.interfaces.length === 0
            ? i18n.t("gaps:detail.noInterfaces")
            : i18n.t("gaps:detail.noCableNoWifi")
          : null
      ),
    },
    {
      id: "shared-mac",
      title: i18n.t("gaps:checks.sharedMac.title"),
      why: i18n.t("gaps:checks.sharedMac.why"),
      kind: "host",
      count: (count) => i18n.t("gaps:units.macs", { count }),
      items: sharedMacs,
    },
    {
      id: "appliance-mgmt",
      title: i18n.t("gaps:checks.applianceMgmt.title"),
      why: i18n.t("gaps:checks.applianceMgmt.why"),
      kind: "appliance",
      count: (count) => i18n.t("common:counts.appliances", { count }),
      items: appliances
        // An unmanaged appliance (#529) has no address to record; one with an
        // address in a network it routes (#624) is found by that.
        .filter((a) => !applianceIp(a) && a.managed !== false && !isCloudKind(a.kind))
        .map((a) => ({ key: a.id, name: a.name, href: `/appliances/${a.id}`, detail: i18n.t("gaps:detail.noManagementIp") }))
        .sort(byName),
    },
    {
      id: "appliance-placement",
      title: i18n.t("gaps:checks.appliancePlacement.title"),
      why: i18n.t("gaps:checks.appliancePlacement.why"),
      kind: "appliance",
      count: (count) => i18n.t("common:counts.appliances", { count }),
      items: appliances
        .filter((a) => a.virtual && a.parent_host_ids.length === 0 && !nodesHidden(a) && !atCloud(a))
        .map((a) => ({ key: a.id, name: a.name, href: `/appliances/${a.id}`, detail: i18n.t("gaps:detail.noEligibleNode") }))
        .sort(byName),
    },
    {
      id: "wifi-no-site",
      title: i18n.t("gaps:checks.wifiNoSite.title"),
      why: i18n.t("gaps:checks.wifiNoSite.why"),
      kind: "wifi",
      count: (count) => i18n.t("gaps:units.wifis", { count }),
      items: wifis
        .filter((w) => !reach.get(w.id))
        .map((w) => ({ key: w.id, name: w.ssid, href: `/wifis/${w.id}`, detail: i18n.t("gaps:detail.noNetworkNoAp") }))
        .sort(byName),
    },
  ];
}

/** The objects named by any check, once each (by their page): the Home's count. */
export const gapObjects = (checks: GapCheck[]) =>
  new Set(checks.flatMap((c) => c.items.flatMap((i) => [i.href, ...(i.also ?? []).map((a) => a.href)]))).size;
