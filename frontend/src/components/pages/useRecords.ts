import { useMemo } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Boxes, MapPin, Network, NotebookText, Server, Waypoints, Wifi, type LucideIcon } from "lucide-react";

import { listAppliances } from "@/api/endpoints/appliances";
import { listClusters } from "@/api/endpoints/clusters";
import { listHostsOverview } from "@/api/endpoints/hosts";
import { IN_LINE_OVERVIEW_KEY, listInLineOverview } from "@/api/endpoints/inLineDevices";
import { listNetworks } from "@/api/endpoints/networks";
import { namesOf, searchChoices } from "@/api/endpoints/search";
import { listSites } from "@/api/endpoints/sites";
import { listVips } from "@/api/endpoints/vips";
import { listWifis } from "@/api/endpoints/wifis";
import { useOfflineStatus } from "@/api/offlineCache";
import type { ApplianceKind, Choice, HostRole } from "@/api/schemas";
import { CHOICES_KEY } from "@/components/common/useChoices";
import { KIND_ICON, KIND_LABEL } from "@/components/appliances/parts";
import type { ChipColor, ChipTone } from "@/components/common/Chip";
import { IN_LINE_ICON, inLineKind } from "@/components/inLine/parts";
import i18n from "@/i18n";
import { clusterColor } from "@/lib/clusterColor";
import { ROLE_META } from "@/lib/hostRoles";
import type { PageLink, PageLinkKind } from "@/lib/pageLinks";
import { usePages } from "./usePages";

/** A record a page can link to, as its chip and the `@` list show it. */
export interface PageRecord extends PageLink {
  name: string;
  /** What tells two of them apart in the `@` list: an address, a description. */
  detail: string;
  /** Drawn after the name on the chip: a network's VLAN. */
  extra?: string;
  icon: LucideIcon;
  tone: ChipTone | ChipColor;
  mono: boolean;
}

export interface PageRecords {
  get: (link: PageLink) => PageRecord | undefined;
  /** The ones with this text, for `@`: hosts and appliances are asked of the
   *  API, a few of each. */
  find: (q: string, signal: AbortSignal) => Promise<PageRecord[]>;
  /** Known not to exist: false while its list hasn't been read. */
  isGone: (link: PageLink) => boolean;
}

/** Of each kind, when one types after an `@`: more than it shows. */
const FOUND = 20;

const join = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" · ");

const hostRecord = (id: string, name: string, role: HostRole | null | undefined, detail: string): PageRecord => ({
  kind: "host", id, name, detail, icon: role ? ROLE_META[role].icon : Server, tone: "neutral", mono: true,
});
const applianceRecord = (id: string, name: string, kind: ApplianceKind, model: string | null | undefined, ip: string | null | undefined): PageRecord => ({
  kind: "appliance", id, name, detail: join(ip, model ?? KIND_LABEL[kind]), icon: KIND_ICON[kind], tone: "appliance", mono: true,
});
const fromChoice = (c: Choice) =>
  c.kind === "host"
    ? hostRecord(c.id, c.name, c.role as HostRole | undefined, join(c.address, c.description))
    : applianceRecord(c.id, c.name, c.type as ApplianceKind, c.model, c.address);

/** Asked of the API by id (#752): a workspace has too many of them to read. */
const isAsked = (l: PageLink) => (l.kind === "host" || l.kind === "appliance") && l.id !== "deleted";

/** The records `links` point at, each with its name of today: a page draws its
 *  links with them. The short lists are the ones the pages already hold; the
 *  hosts and the appliances are read whole only offline, off the copy. */
export function useRecords(links: PageLink[]): PageRecords {
  const { offline } = useOfflineStatus();
  const ids = [...new Set(links.filter(isAsked).map((l) => l.id))].sort();
  const named = useQuery({
    queryKey: [...CHOICES_KEY, "record", ids],
    queryFn: () => namesOf(ids),
    enabled: !offline && ids.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
  const askedIds = ids.join(" ");
  const names = named.data;
  const asked = named.isPlaceholderData ? undefined : names;
  const sites = useQuery({ queryKey: ["sites"], queryFn: listSites }).data;
  const networks = useQuery({ queryKey: ["networks"], queryFn: listNetworks }).data;
  // Used offline only, and back online it is enabled until another read says so:
  // a refetch then would read every host on a page that asks for a few (#754).
  const hosts = useQuery({
    queryKey: ["hosts", "overview"],
    queryFn: listHostsOverview,
    enabled: offline,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  }).data;
  const appliances = useQuery({ queryKey: ["appliances"], queryFn: listAppliances, enabled: offline }).data;
  const vips = useQuery({ queryKey: ["vips"], queryFn: listVips }).data;
  const clusters = useQuery({ queryKey: ["clusters"], queryFn: listClusters }).data;
  const wifis = useQuery({ queryKey: ["wifis"], queryFn: listWifis }).data;
  const inLine = useQuery({ queryKey: IN_LINE_OVERVIEW_KEY, queryFn: listInLineOverview }).data;
  const pages = usePages().data;

  return useMemo(() => {
    const read: Record<PageLinkKind, PageRecord[] | undefined> = {
      site: sites?.map((s) => ({ kind: "site", id: s.id, name: s.name, detail: s.description ?? "", icon: MapPin, tone: "neutral", mono: false })),
      network: networks?.map((n) => {
        const vlan = n.vlan != null ? i18n.t("networks:vlan", { vlan: n.vlan }) : undefined;
        return { kind: "network", id: n.id, name: n.subnet, detail: join(n.description, vlan), extra: vlan, icon: Network, tone: "neutral", mono: true };
      }),
      host: offline ? hosts?.map((h) => hostRecord(h.id, h.hostname, h.role, join(h.interfaces.find((i) => i.ip)?.ip, h.description))) : undefined,
      appliance: offline ? appliances?.map((a) => applianceRecord(a.id, a.name, a.kind, a.model, a.management_ip)) : undefined,
      vip: vips?.map((v) => ({ kind: "vip", id: v.id, name: v.hostname, detail: join(v.ip, v.description), icon: Waypoints, tone: "vip", mono: true })),
      cluster: clusters?.map((c) => ({ kind: "cluster", id: c.id, name: c.name, detail: c.description ?? "", icon: Boxes, tone: clusterColor(c.id), mono: true })),
      wifi: wifis?.map((w) => ({ kind: "wifi", id: w.id, name: w.ssid, detail: w.description ?? "", icon: Wifi, tone: "neutral", mono: true })),
      page: pages?.map((p) => ({ kind: "page", id: p.id, name: p.title, detail: "", icon: NotebookText, tone: "neutral", mono: false })),
      "in-line-device": inLine?.map((d) => ({
        kind: "in-line-device",
        id: d.id,
        name: d.name,
        detail: join(d.model ?? inLineKind(d.kind), d.description),
        icon: IN_LINE_ICON[d.kind],
        tone: "neutral",
        mono: true,
      })),
    };
    const all = Object.values(read).flatMap((list) => list ?? []);
    const byLink = new Map([...all, ...(offline ? [] : (names ?? []).map(fromChoice))].map((r) => [`${r.kind}/${r.id}`, r]));
    const get = (l: PageLink) => byLink.get(`${l.kind}/${l.id}`);
    return {
      get,
      find: async (q, signal) => {
        if (offline) return all;
        const answer = await searchChoices({ purpose: "record", about: {}, q, chosen: [], all: false, apart: false, limit: FOUND }, signal).catch(() => null);
        return [...all, ...(answer?.choices ?? []).map(fromChoice)];
      },
      isGone: (l) => !get(l) && (l.id === "deleted" || (!offline && isAsked(l) ? !!asked && askedIds.split(" ").includes(l.id) : !!read[l.kind])),
    };
  }, [offline, names, asked, askedIds, sites, networks, hosts, appliances, vips, clusters, wifis, inLine, pages]);
}
