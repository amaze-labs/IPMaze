import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Boxes, MapPin, Network, NotebookText, Server, Waypoints, Wifi, type LucideIcon } from "lucide-react";

import { listAppliances } from "@/api/endpoints/appliances";
import { listClusters } from "@/api/endpoints/clusters";
import { listHostsOverview } from "@/api/endpoints/hosts";
import { IN_LINE_OVERVIEW_KEY, listInLineOverview } from "@/api/endpoints/inLineDevices";
import { listNetworks } from "@/api/endpoints/networks";
import { listSites } from "@/api/endpoints/sites";
import { listVips } from "@/api/endpoints/vips";
import { listWifis } from "@/api/endpoints/wifis";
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
  all: PageRecord[];
  /** Known not to exist: false while its list hasn't been read. */
  isGone: (link: PageLink) => boolean;
}

const join = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" · ");

/** Every record of the workspace, off the lists the pages and the search
 *  already hold: a page draws each link with the record's name of today. */
export function useRecords(): PageRecords {
  const sites = useQuery({ queryKey: ["sites"], queryFn: listSites }).data;
  const networks = useQuery({ queryKey: ["networks"], queryFn: listNetworks }).data;
  const hosts = useQuery({ queryKey: ["hosts", "overview"], queryFn: listHostsOverview }).data;
  const appliances = useQuery({ queryKey: ["appliances"], queryFn: listAppliances }).data;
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
      host: hosts?.map((h) => ({
        kind: "host",
        id: h.id,
        name: h.hostname,
        detail: join(h.interfaces.find((i) => i.ip)?.ip, h.description),
        icon: h.role ? ROLE_META[h.role].icon : Server,
        tone: "neutral",
        mono: true,
      })),
      appliance: appliances?.map((a) => ({
        kind: "appliance",
        id: a.id,
        name: a.name,
        detail: join(a.management_ip, a.model ?? KIND_LABEL[a.kind]),
        icon: KIND_ICON[a.kind],
        tone: "appliance",
        mono: true,
      })),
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
    const byLink = new Map(all.map((r) => [`${r.kind}/${r.id}`, r]));
    const get = (l: PageLink) => byLink.get(`${l.kind}/${l.id}`);
    return { all, get, isGone: (l) => !get(l) && (l.id === "deleted" || !!read[l.kind]) };
  }, [sites, networks, hosts, appliances, vips, clusters, wifis, pages, inLine]);
}
