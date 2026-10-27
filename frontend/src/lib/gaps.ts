/**
 * Gaps (#241): what the inventory records only halfway, read off the read
 * models the other pages already hold. Never health: nothing here says a
 * device is up or wrong on the network, only what its record is missing.
 *
 * Every check is ONE place: the page lists them, the Home counts the
 * objects they name.
 */
import type { ApplianceOverview, HostOverview, Wifi, WifiOverview } from "@/api/schemas";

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
  /** What one entry is, for the section's count: [one, many]. */
  unit: [string, string];
  items: GapItem[];
}

const hostHref = (h: HostOverview) => `/hosts/${h.id}`;
const byName = (a: GapItem, b: GapItem) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

function hostNoSite(h: HostOverview): string | null {
  if (h.site_id) return null;
  const sites = new Set(h.interfaces.flatMap((i) => (i.network ? [i.network.site_id] : [])));
  // One site and still no Site: the only network it votes with is an
  // overlay's, which never votes (`derive_host_sites`).
  if (sites.size === 0) return "no interface on a network";
  if (sites.size === 1) return "only on an overlay network";
  return `networks at ${sites.size} sites`;
}

/** A host has an address: a static IP or a DHCP interface. The one rule the
 *  "Hosts with no address" check and the Hosts split view's count share. */
export const hasAddress = (h: HostOverview) => h.interfaces.some((i) => i.ip || i.addressing === "dhcp");

export function computeGaps(
  hosts: HostOverview[],
  appliances: ApplianceOverview[],
  wifis: Wifi[],
  wifiOverview: WifiOverview[]
): GapCheck[] {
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
      const [first, ...rest] = [...owners.values()].sort((a, b) => a.hostname.localeCompare(b.hostname));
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
      title: "Hosts with no site",
      why: "Left out of every per-site view: the Home, the sites, the ?site= scopes.",
      kind: "host",
      unit: ["host", "hosts"],
      items: hostItems(hostNoSite),
    },
    {
      id: "vm-placement",
      title: "VMs with no node",
      why: "Nobody recorded where they run. A VM with nodes but no current one is not a gap.",
      kind: "host",
      unit: ["VM", "VMs"],
      items: hostItems((h) => (h.kind === "virtual" && h.parent_host_ids.length === 0 ? "no eligible node" : null)),
    },
    {
      id: "static-no-ip",
      title: "Static interfaces with no address",
      why: "Static, but no IP: nothing is reserved, published or found by address.",
      kind: "host",
      unit: ["host", "hosts"],
      items: hostItems((h) => {
        const names = h.interfaces.filter((i) => i.addressing === "static" && !i.ip).map((i) => i.label);
        return names.length ? names.join(", ") : null;
      }),
    },
    {
      id: "host-no-address",
      title: "Hosts with no address",
      why: "No static IP and no DHCP interface: MazeDNS, the inventories and search by IP skip them.",
      kind: "host",
      unit: ["host", "hosts"],
      items: hostItems((h) =>
        hasAddress(h)
          ? null
          : h.interfaces.length === 0
            ? "no interfaces recorded"
            : "no IP, no DHCP"
      ),
    },
    {
      id: "physical-unconnected",
      title: "Physical hosts with no connection",
      why: "No cable and no Wi-Fi recorded: the cabling view and the path stop at them.",
      kind: "host",
      unit: ["host", "hosts"],
      items: hostItems((h) =>
        h.kind === "physical" && !h.interfaces.some((i) => i.cabled_to || i.wifi)
          ? h.interfaces.length === 0
            ? "no interfaces recorded"
            : "no cable, no Wi-Fi"
          : null
      ),
    },
    {
      id: "shared-mac",
      title: "Same MAC on two hosts",
      why: "A MAC is not unique in the schema, so a copy-paste slip is never refused.",
      kind: "host",
      unit: ["MAC", "MACs"],
      items: sharedMacs,
    },
    {
      id: "appliance-mgmt",
      title: "Appliances with no management IP",
      why: "Not published, not found by address.",
      kind: "appliance",
      unit: ["appliance", "appliances"],
      items: appliances
        .filter((a) => !a.management_ip)
        .map((a) => ({ key: a.id, name: a.name, href: `/appliances/${a.id}`, detail: "no management IP" }))
        .sort(byName),
    },
    {
      id: "wifi-no-site",
      title: "Wi-Fi reaching no site",
      why: "No network uses it and no AP broadcasts it: it shows up on no site.",
      kind: "wifi",
      unit: ["Wi-Fi", "Wi-Fi"],
      items: wifis
        .filter((w) => !reach.get(w.id))
        .map((w) => ({ key: w.id, name: w.ssid, href: `/wifis/${w.id}`, detail: "no network, no AP" }))
        .sort(byName),
    },
  ];
}

/** The objects named by any check, once each (by their page): the Home's count. */
export const gapObjects = (checks: GapCheck[]) =>
  new Set(checks.flatMap((c) => c.items.flatMap((i) => [i.href, ...(i.also ?? []).map((a) => a.href)]))).size;
