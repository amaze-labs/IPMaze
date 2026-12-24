import type { ApplianceOverview, HostOverview, HostOverviewInterface, OverviewPort } from "@/api/schemas";
import { airUplink } from "@/lib/appliances";
import { currentNodeId } from "@/lib/hostTree";
import i18n from "@/i18n";
import { applianceKindLabel, cableColor, COL, Drawing, hostKindLabel, textW, vlanColor } from "@/lib/infra/draw";
import type { HostCable, InfraModel, SiteModel } from "@/lib/infra/model";
import { resolvePanel } from "@/lib/panelLayout";
import { cellMark, portTag } from "@/lib/ports";
import { isCellularMedia } from "@/api/schemas";
import { uplinkCloud, uplinkSpeed, wanClouds } from "@/lib/uplinks";

/**
 * The path of ONE host to the Internet: the host (inside the node it runs on
 * when it is a VM), its cables, then — along the recorded appliance links —
 * the shortest way from each appliance it is cabled to up to a router, and
 * the router's WAN. Every hop is a real record; when one is missing the path
 * stops there and says so. Of the start's cables, the path is the ones that
 * carry the address (#238); the others are drawn, grey, off the path.
 *
 * A host with no cable whose interface is on a Wi-Fi (#363) goes through the
 * air: a dashed hop labelled with the SSID to the APs it joins, or — joining
 * none in particular — to every AP broadcasting the Wi-Fi on its network's
 * site, then from each AP along its recorded cables as from a switch. No AP
 * is ever picked for it: several are drawn as independent paths. An AP
 * uplinked to another one over the air (#580) goes on through that one, by a
 * dashed hop; only upwards, since nothing reaches the Internet through what
 * hangs off it.
 */
export interface PathAnswer {
  host: HostOverview;
  node: HostOverview | null;
  ip: string;
  vlan: number | null;
  gateway: string | null;
  hops: number | null;
  note: string;
}

interface Hop { a: ApplianceOverview; col: number }

/**
 * The interfaces whose cables carry `iface`'s address (#238), from the
 * records only: a VM's interface → the bridge it is attached to on its node,
 * then `bridged_to_interface_id` down to a bond device (→ its members) or a
 * plain interface. `names` is the chain as walked (`vmbr0 → eth0`). Null when
 * a link of it is not recorded — never guessed.
 */
function carriers(h: HostOverview, node: HostOverview | null, iface: HostOverviewInterface | undefined) {
  if (!iface) return null;
  const host = node ?? h;
  const bridge = node ? iface.bridges.find((b) => b.host_id === node.id) : undefined;
  let cur = node ? host.interfaces.find((i) => i.id === bridge?.bridge_interface_id) : iface;
  const names: string[] = [];
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    names.push(cur.label);
    const next: string | null = cur.bridged_to_interface_id;
    if (!next) break;
    cur = host.interfaces.find((i) => i.id === next);
  }
  if (!cur) return null;
  if (cur.represents_bond_id) {
    const members = host.bonds.find((b) => b.id === cur!.represents_bond_id)?.member_ids ?? [];
    return members.length ? { names, ids: new Set(members) } : null;
  }
  return { names, ids: new Set([cur.id]) };
}

/** Cables that are a recorded host bond: 2+ members of the same one. */
const isBond = (cs: HostCable[]) => cs.length > 1 && cs.every((c) => c.bondId && c.bondId === cs[0].bondId);
interface Edge { from: string; to: string; ports: [OverviewPort, OverviewPort][] }

function hostPath(m: InfraModel, s: SiteModel, h: HostOverview) {
  const nodeId = h.kind === "virtual" ? currentNodeId(h) : null;
  const node = nodeId ? m.hostById.get(nodeId) ?? null : null;
  const start = node ?? h;
  const all = s.hostCables.filter((c) => c.host.id === start.id);
  // the cables that carry the address; when the chain is not recorded, all of
  // them stay on the path, as nothing says which one does
  const iface = h.interfaces.find((i) => i.ip) ?? h.interfaces.find((i) => i.network);
  const via = carriers(h, node, iface);
  const carried = via ? all.filter((c) => via.ids.has(c.ifaceId)) : [];
  const cables = carried.length ? carried : all;
  const others = carried.length ? all.filter((c) => !via!.ids.has(c.ifaceId)) : [];
  // no cable: through the air, when an interface of it is on a Wi-Fi (#363)
  const airIface = cables.length || node ? undefined : iface?.wifi ? iface : h.interfaces.find((i) => i.wifi);
  const air = airIface?.wifi
    ? {
        iface: airIface,
        ssid: airIface.wifi.ssid,
        joined: airIface.wifi.aps.length > 0,
        aps: (airIface.wifi.aps.length
          ? airIface.wifi.aps.map((a) => m.applianceById.get(a.id)).filter((a): a is ApplianceOverview => !!a)
          : s.appliances.filter((a) => a.kind === "ap" && a.site_id === airIface.network?.site_id && a.wifis.some((w) => w.id === airIface.wifi!.wifi_id))
        ).sort((x, y) => x.name.localeCompare(y.name)),
      }
    : null;
  // appliance graph of the site (a LAG is several links between one pair)
  // `ports`: null = over the air (#580), from an access point to its upstream
  const adj = new Map<string, { to: ApplianceOverview; ports: [OverviewPort, OverviewPort] | null }[]>();
  for (const l of s.links) {
    adj.set(l.a.id, [...(adj.get(l.a.id) ?? []), { to: l.b, ports: [l.aPort, l.bPort] }]);
    adj.set(l.b.id, [...(adj.get(l.b.id) ?? []), { to: l.a, ports: [l.bPort, l.aPort] }]);
  }
  for (const a of s.appliances) {
    const up = s.appliances.find((x) => x.id === airUplink(a)?.id);
    if (up) adj.set(a.id, [...(adj.get(a.id) ?? []), { to: up, ports: null }]);
  }
  /** Shortest chain from `a` to a router (a itself when it is one). */
  const toRouter = (a: ApplianceOverview): ApplianceOverview[] => {
    const prev = new Map<string, ApplianceOverview | null>([[a.id, null]]);
    const queue = [a];
    while (queue.length) {
      const cur = queue.shift()!;
      if (cur.kind === "router") {
        const chain: ApplianceOverview[] = [];
        for (let x: ApplianceOverview | null = cur; x; x = prev.get(x.id) ?? null) chain.unshift(x);
        return chain;
      }
      for (const n of adj.get(cur.id) ?? []) if (!prev.has(n.to.id)) { prev.set(n.to.id, cur); queue.push(n.to); }
    }
    return [a]; // no router reachable: the path ends here
  };
  const firsts = air ? air.aps : [...new Map(cables.map((c) => [c.appliance.id, c.appliance])).values()];
  const chains = firsts.map(toRouter);
  const col = new Map<string, number>();
  for (const ch of chains) ch.forEach((a, i) => col.set(a.id, Math.max(col.get(a.id) ?? 0, i + 1)));
  // an appliance reached only by an off-path cable keeps its box, no chain
  for (const c of others) if (!col.has(c.appliance.id)) col.set(c.appliance.id, 1);
  const hops: Hop[] = [...col.entries()].map(([id, c]) => ({ a: m.applianceById.get(id)!, col: c }));
  const edges: Edge[] = [];
  const edge = (from: string, to: string, p: [OverviewPort, OverviewPort] | null) => {
    const e = edges.find((x) => x.from === from && x.to === to);
    if (!p) { if (!e) edges.push({ from, to, ports: [] }); }
    else if (e) { if (!e.ports.some(([q]) => q.id === p[0].id)) e.ports.push(p); }
    else edges.push({ from, to, ports: [p] });
  };
  for (const ch of chains) for (let i = 0; i + 1 < ch.length; i++) {
    for (const n of adj.get(ch[i].id) ?? []) if (n.to.id === ch[i + 1].id) edge(ch[i].id, ch[i + 1].id, n.ports);
  }
  const router = chains.map((ch) => ch[ch.length - 1]).filter((a) => a.kind === "router").sort((p, q) => (col.get(q.id) ?? 0) - (col.get(p.id) ?? 0))[0] ?? null;

  // where independent paths first meet: the first appliance of the first
  // chain that every chain reaches
  const meet = chains.length > 1 ? chains[0].find((a) => chains.every((c) => c.some((x) => x.id === a.id))) ?? null : null;
  // the answer line
  const bond = isBond(cables);
  const names = via?.names.join(" → ") ?? "";
  const chain = via && carried.length ? (bond ? i18n.t("infrastructure:path.note.chainBond", { chain: names, members: cables.map((c) => c.ifName).join(" + ") }) : names) : null;
  const addr = air?.iface ?? iface;
  const net = addr?.network ? m.networkById.get(addr.network.id) : undefined;
  const airNote = (aps: string) =>
    i18n.t(air!.joined ? "infrastructure:path.note.airJoins" : "infrastructure:path.note.airAny", { ssid: air!.ssid, aps, count: air!.aps.length });
  const answer: PathAnswer = {
    host: h,
    node,
    ip: addr?.ip
      ? `${addr.ip}/${net?.subnet.split("/")[1] ?? ""}`
      : addr?.addressing === "dhcp"
        ? i18n.t("infrastructure:path.dhcpOn", { subnet: net?.subnet ?? "" })
        : i18n.t("infrastructure:path.noAddress"),
    vlan: addr?.network?.vlan ?? null,
    gateway: net?.gateway ?? null,
    hops: firsts.length ? Math.max(0, ...hops.map((x) => x.col)) + (router?.ports.some((p) => p.role === "wan") ? 1 : 0) : null,
    note: air
      ? i18n.t("infrastructure:path.note.end", {
          text: [
            air.aps.length ? airNote(air.aps.map((a) => a.name).join(", ")) : i18n.t("infrastructure:path.note.airNoAp", { ssid: air.ssid }),
            firsts.length > 1 && meet ? i18n.t("infrastructure:path.note.meetAt", { name: meet.name }) : null,
            air.aps.length && !router ? i18n.t("infrastructure:path.note.noRouterBeyond") : null,
          ]
            .filter(Boolean)
            .join(" · "),
        })
      : !cables.length
      ? h.kind === "virtual" && !node
        ? i18n.t("infrastructure:path.note.nodeUnknown")
        : i18n.t("infrastructure:path.note.noCable")
      : firsts.length > 1
        ? meet
          ? i18n.t("infrastructure:path.note.independentMeet", { count: firsts.length, name: meet.name })
          : i18n.t("infrastructure:path.note.independent", { count: firsts.length })
        : i18n.t("infrastructure:path.note.end", {
            text: [
              chain
                ? !others.length
                  ? i18n.t("infrastructure:path.note.through", { chain })
                  : node
                    ? i18n.t("infrastructure:path.note.throughShareNode", { chain, n: cables.length, count: all.length })
                    : i18n.t("infrastructure:path.note.throughShare", { chain, n: cables.length, count: all.length })
                : node
                  ? bond
                    ? i18n.t("infrastructure:path.note.linksNodeBond", { count: cables.length })
                    : i18n.t("infrastructure:path.note.linksNode", { count: cables.length })
                  : bond
                    ? i18n.t("infrastructure:path.note.linksBond", { count: cables.length })
                    : i18n.t("infrastructure:path.note.links", { count: cables.length }),
              !chain && cables.length > 1 ? i18n.t("infrastructure:path.note.whichCarries") : null,
              router ? null : i18n.t("infrastructure:path.note.noRouterBeyond"),
            ]
              .filter(Boolean)
              .join(" · "),
          }),
  };
  return { answer, start, cables, others, air, chain: via && carried.length ? via.names : null, hops, edges, router };
}

/** An access point's uplink over the air (#580), said in its box. */
const airText = (a: ApplianceOverview) => {
  const up = airUplink(a);
  return up ? i18n.t("infrastructure:cabling.airUplink", { name: up.name }) : null;
};

export function drawPath(d: Drawing, m: InfraModel, s: SiteModel, h: HostOverview, vertical: boolean) {
  const { answer, start, cables, others, air, chain, hops, edges, router } = hostPath(m, s, h);
  // one Internet per recorded line (#361), else one for every WAN; two or
  // more lines: their wires' labels would meet at the router, so each cloud
  // names its WAN port and speed itself
  const nets = router ? wanClouds(router) : [];
  const netSub = nets.map((wc) => {
    const look = wc.uplink ? uplinkCloud(wc.uplink) : null;
    return nets.length > 1
      ? [wc.ports.map((p) => portTag(p, "WAN ")).join(" · "), look?.sub, wc.uplink ? uplinkSpeed(wc.uplink) : null].filter(Boolean).join(" · ")
      : look?.sub;
  });
  // node widths fit their longest name
  const applW = Math.max(0, ...hops.map((x) => Math.max(textW(x.a.name, 34), textW(x.a.model ?? "", 17), textW(airText(x.a) ?? "", 17)) + 50));
  const W = {
    host: Math.max(380, textW(h.hostname, answer.node ? 26 : 32) + 80, answer.node ? textW(answer.node.hostname, 32) + 50 : 0, textW(answer.ip, 22) + 50),
    switch: Math.max(540, applW),
    router: Math.max(400, applW, answer.gateway ? textW(i18n.t("infrastructure:path.gatewayVlan", { gw: answer.gateway, vlan: answer.vlan ?? "" }), 17) + 80 : 0),
    ap: Math.max(360, applW),
    internet: Math.max(300, ...netSub.map((t) => (t ? textW(t, 14) + 70 : 0))),
  };
  // a router draws its panel (when it has ports) and its gateway under it
  const routerPanel = hops.some((x) => x.a.kind === "router" && x.a.ports.length > 0);
  // an access point says its uplink over the air, and draws its panel unless
  // that is all there is to say (nothing of it holds a cable of the path)
  const lit = new Set([...cables.map((c) => c.port.id), ...others.map((c) => c.port.id), ...edges.flatMap((e) => e.ports.flat().map((p) => p.id))]);
  const showsPanel = (a: ApplianceOverview) => a.ports.length > 0 && (!airUplink(a) || a.ports.some((p) => lit.has(p.id)));
  const apH = Math.max(180, ...hops.filter((x) => x.a.kind === "ap").map((x) => 128 + (airUplink(x.a) ? 30 : 0) + (showsPanel(x.a) ? 98 : 0)));
  const H = { host: answer.node ? 300 : 190, switch: 230, router: Math.max(200, 128 + (routerPanel ? 98 : 0) + (answer.gateway ? 76 : 0)), ap: apH, internet: 150 } as const;
  const STEP = 300;
  const kindOf = (a: ApplianceOverview) => (a.kind === "switch" ? "switch" : a.kind === "router" ? "router" : "ap");
  type Node = { key: string; kind: keyof typeof W; col: number; row: number };
  const nodes: Node[] = [{ key: "host", kind: "host", col: 0, row: 0 }];
  const maxCol = Math.max(0, ...hops.map((x) => x.col));
  for (let c = 1; c <= maxCol; c++) hops.filter((x) => x.col === c).forEach((x, i) => nodes.push({ key: x.a.id, kind: kindOf(x.a), col: c, row: i }));
  // every WAN of the router, each its own wire to the one Internet
  const wans = router?.ports.filter((p) => p.role === "wan") ?? [];
  const wanIds = new Set(wans.map((p) => p.id));
  nets.forEach((_, k) => nodes.push({ key: `net${k}`, kind: "internet", col: maxCol + 1, row: k }));
  // columns of the chain: x (or y, vertical) of each column
  const colAt: number[] = [];
  for (let c = 0, at = 0; c <= maxCol + 1; c++) {
    colAt.push(at);
    const inCol = nodes.filter((n) => n.col === c);
    at += Math.max(0, ...inCol.map((n) => (vertical ? H : W)[n.kind])) + STEP;
  }
  const rowsIn = (c: number) => nodes.filter((n) => n.col === c).length;
  const box = new Map<string, { x: number; y: number; w: number; h: number }>();
  for (const n of nodes) {
    const w = W[n.kind], hh = H[n.kind];
    const off = (n.row - (rowsIn(n.col) - 1) / 2) * (vertical ? 620 : 420);
    box.set(n.key, vertical ? { x: off - w / 2, y: colAt[n.col], w, h: hh } : { x: colAt[n.col], y: off - hh / 2, w, h: hh });
  }

  // one colour per cable (#237): its wire, its label line, the port at each
  // end and the host's NIC — so a lit port says which cable it holds
  const cableCol = new Map<string, string>();
  let nth = 0;
  for (const c of cables) cableCol.set(c.port.id, cableColor(nth++));
  for (const e of edges) for (const [p, q] of e.ports) { const k = cableColor(nth++); cableCol.set(p.id, k); cableCol.set(q.id, k); }
  const nicCol = new Map(cables.map((c) => [c.ifName, cableCol.get(c.port.id)!]));
  // the start's other cables: drawn, off the path
  const offIds = new Set(others.map((c) => c.port.id));
  /** Texts side by side on one line, each in its own colour. Advanced by
   *  `textW` minus what it overcounts on spaces and commas (~0.3 em, not
   *  0.6), or the pieces drift apart. */
  const run = (x: number, y: number, parts: [string, string][], size: number) => {
    // adjacent pieces of one colour as one text: fewer estimates to add up
    const merged = parts.reduce<[string, string][]>((acc, [t, c]) => {
      const last = acc[acc.length - 1];
      if (last && last[1] === c) last[0] += t;
      else acc.push([t, c]);
      return acc;
    }, []);
    for (const [text, color] of merged) {
      d.text({ x, y, text, size, color });
      x += textW(text, size) - (text.match(/[ ,]/g)?.length ?? 0) * 0.3 * size;
    }
  };
  const nics = (names: string[]): [string, string][] =>
    names.flatMap((n, i): [string, string][] => [...(i ? [[" · ", COL.mute] as [string, string]] : []), [n, nicCol.get(n) ?? COL.mute]]);
  /** An appliance's panel, each port on the path in its cable's colour. */
  const panelAt = (a: ApplianceOverview, x: number, y: number, w: number) => {
    const panel = resolvePanel(a.ports, a.panel_layout);
    const xs: number[] = [];
    let cx = x + 30;
    panel.tracks.forEach((t) => { xs.push(cx); cx += t === "gap" ? 9 : t === "cell" ? 30 : t === "cage" ? 18 : 16; });
    d.rect({ x: x + 22, y, width: Math.min(w - 44, cx - x - 14), height: 44, strokeColor: "#a1a1aa", backgroundColor: "#f4f4f5" });
    for (const c of panel.cells) {
      const isWan = wanIds.has(c.port.id);
      const k = cableCol.get(c.port.id) ?? (isWan ? COL.mute : null);
      const off = offIds.has(c.port.id);
      const look = { x: xs[c.col - 1], y: c.span ? y + 15 : y + 6 + (c.row - 1) * 16, height: 12, strokeColor: isWan ? COL.wan : k ?? "#a1a1aa", backgroundColor: k ?? (off ? COL.hair : COL.white), strokeWidth: k ? 2 : 1 };
      // a cellular modem (#361): a pill
      if (isCellularMedia(c.port.media)) d.ellipse({ ...look, width: 26 });
      else d.rect({ ...look, width: 14 });
    }
    const on = a.ports.filter((p) => cableCol.has(p.id) || wanIds.has(p.id));
    run(x + 22, y + 66, [[i18n.t("infrastructure:path.portsOnPath"), COL.mute], ...on.flatMap((p, i): [string, string][] => [
      ...(i ? [[", ", COL.mute] as [string, string]] : []),
      [p.role === "mgmt" ? "MGMT" : cellMark(p), cableCol.get(p.id) ?? COL.mute],
    ])], 17);
  };

  for (const n of nodes) {
    const { x, y, w, h: hh } = box.get(n.key)!;
    if (n.kind === "internet") {
      const k = Number(n.key.slice(3));
      const look = nets[k]?.uplink ? uplinkCloud(nets[k].uplink!) : null;
      d.cloud(x + w / 2, y, netSub[k], { w, h: hh, size: 32, wired: false, title: look?.title, faint: look?.faint });
      continue;
    }
    if (n.kind === "host") {
      const vc = vlanColor(answer.vlan);
      d.rect({ x, y, width: w, height: hh, strokeColor: vc, backgroundColor: COL.white, strokeWidth: 2 });
      if (answer.node) {
        d.text({ x: x + 22, y: y + 16, text: answer.node.hostname, size: 32, link: `/hosts/${answer.node.id}` });
        d.text({ x: x + 22, y: y + 58, text: i18n.t("infrastructure:path.physicalNode"), size: 16, color: COL.mute });
        d.rect({ x: x + 22, y: y + 96, width: w - 44, height: 110, strokeColor: vc, backgroundColor: COL.vmBg, strokeWidth: 2 });
        d.text({ x: x + 40, y: y + 108, text: `${h.hostname} · VM`, size: 26, link: `/hosts/${h.id}` });
        d.text({ x: x + 40, y: y + 146, text: `${answer.ip}${answer.vlan != null ? ` · VLAN ${answer.vlan}` : ""}`, size: 16, color: COL.mute });
        if (chain) run(x + 40, y + 172, [[i18n.t("infrastructure:path.via"), COL.mute], ...chain.flatMap((n, i): [string, string][] => [...(i ? [[" → ", COL.mute] as [string, string]] : []), [n, nicCol.get(n) ?? COL.mute]])], 14);
        // every cable of the node, the ones off the path grey
        const nodeCables = [...cables, ...others];
        run(x + 22, y + 226, [[`${i18n.t("infrastructure:path.nodeCables", { count: nodeCables.length })}${nodeCables.length ? "" : i18n.t("infrastructure:path.noneRecorded")}`, COL.mute], ...nics(nodeCables.map((c) => c.ifName))], 16);
      } else {
        d.rect({ x, y, width: 12, height: hh, strokeColor: vc, backgroundColor: vc, roundness: null });
        d.text({ x: x + 24, y: y + 16, text: h.hostname, size: 32, link: `/hosts/${h.id}` });
        d.text({ x: x + 24, y: y + 58, text: [hostKindLabel(h.kind), h.description].filter(Boolean).join(" · "), size: 16, color: COL.mute });
        d.text({ x: x + 24, y: y + 96, text: answer.ip, size: 22, color: COL.net });
        d.text({ x: x + 24, y: y + 132, text: answer.vlan != null ? `VLAN ${answer.vlan}` : i18n.t("infrastructure:scene.noVlan"), size: 18, color: vc });
        run(x + 24, y + 158, [[i18n.t("infrastructure:path.nics"), COL.mute], ...nics(start.interfaces.filter((i) => !i.represents_bond_id).map((i) => i.label))], 14);
      }
      continue;
    }
    const a = m.applianceById.get(n.key)!;
    d.rect({ x, y, width: w, height: hh, strokeColor: COL.appl, backgroundColor: COL.applBg, strokeWidth: 2 });
    d.text({ x: x + 22, y: y + 16, text: a.name, size: 34, link: `/appliances/${a.id}` });
    d.text({ x: x + 22, y: y + 62, text: a.model ?? applianceKindLabel(a.kind), size: 17, color: COL.mute });
    let ry = y + 108;
    const over = airText(a);
    if (over) { d.text({ x: x + 22, y: ry - 6, text: over, size: 17, color: COL.appl }); ry += 30; }
    if (showsPanel(a)) { panelAt(a, x, ry, w); ry += 98; }
    if (a.kind === "router" && answer.gateway) {
      d.rect({ x: x + 22, y: ry, width: w - 44, height: 56, strokeColor: COL.net, backgroundColor: "#eef2ff" });
      d.text({ x: x + 36, y: ry + 16, text: answer.vlan != null ? i18n.t("infrastructure:path.gatewayVlan", { gw: answer.gateway, vlan: answer.vlan }) : i18n.t("infrastructure:path.gateway", { gw: answer.gateway }), size: 17, color: COL.net });
    }
  }

  // ---- links ------------------------------------------------------------------
  const colOf = new Map(nodes.map((n) => [n.key, n.col]));
  const lowest = Math.max(...[...box.values()].map((b) => b.y + b.h));
  const rightmost = Math.max(...[...box.values()].map((b) => b.x + b.w));
  let low = 0;
  // `dim`: per wire, a cable of the start that is not on the path (#238)
  const join = (from: string, to: string, colors: string[], lines: string[], bottom: string, bundle: boolean, dashed = false, dim: boolean[] = []) => {
    const A = box.get(from)!, B = box.get(to)!;
    const wires = colors.length;
    const spread = (wires - 1) * 8; // half the bundle's width
    const wire = (k: number, pts: [number, number][]) => d.line(pts, { strokeColor: colors[k], strokeWidth: dim[k] ? 2 : wires > 1 ? 4 : 3, strokeStyle: dashed ? "dashed" : "solid" });
    // a bond / LAG: its wires gathered by a cyan ring, the LAG mark of the panels
    const ring = (cx: number, cy: number, across: "x" | "y") => {
      if (!bundle) return;
      const long = 2 * spread + 22, short = 34;
      const [rw, rh] = across === "x" ? [long, short] : [short, long];
      d.ellipse({ x: cx - rw / 2, y: cy - rh / 2, width: rw, height: rh, strokeColor: COL.lag, backgroundColor: "transparent", strokeWidth: 2 });
    };
    // the label: one line per cable, each in its wire's colour, top to bottom
    // in the wires' own order; returns where it ends
    const label = (x: number, y: number, up: boolean) => {
      const lh = Math.ceil(17 * 1.25);
      const y0 = up ? y - lines.length * lh : y;
      lines.forEach((l, k) => d.text({ x, y: y0 + k * lh, text: l, size: 17, color: colors[k] }));
      return y0 + lines.length * lh;
    };
    const under = (x: number, y: number) => d.text({ x, y, text: bottom, size: 15, color: bundle ? COL.lag : COL.mute });
    // skipping a column: run under (or beside) the chain, never behind a box
    if ((colOf.get(to) ?? 0) - (colOf.get(from) ?? 0) > 1) {
      const lane = (vertical ? rightmost : lowest) + 90 + low++ * 60;
      for (let k = 0; k < wires; k++) {
        const off = (k - (wires - 1) / 2) * 16;
        wire(k, vertical
          ? [[A.x + A.w, A.y + A.h / 2 + off], [lane, A.y + A.h / 2 + off], [lane, B.y + B.h / 2 + off], [B.x + B.w, B.y + B.h / 2 + off]]
          : [[A.x + A.w / 2 + off, A.y + A.h], [A.x + A.w / 2 + off, lane], [B.x + B.w / 2 + off, lane], [B.x + B.w / 2 + off, B.y + B.h]]);
      }
      if (vertical) ring(A.x + A.w + 40, A.y + A.h / 2, "y");
      else ring(A.x + A.w / 2, A.y + A.h + 40, "x");
      const lx = vertical ? lane + 16 : A.x + A.w / 2 + spread + 30;
      under(lx, label(lx, vertical ? (A.y + B.y) / 2 : lane + 12, false) + 6);
      return;
    }
    for (let k = 0; k < wires; k++) {
      const off = (k - (wires - 1) / 2) * 16;
      wire(k, vertical
        ? [[A.x + A.w / 2 + off, A.y + A.h], [A.x + A.w / 2 + off, (A.y + A.h + B.y) / 2], [B.x + B.w / 2 + off, (A.y + A.h + B.y) / 2], [B.x + B.w / 2 + off, B.y]]
        : [[A.x + A.w, A.y + A.h / 2 + off], [(A.x + A.w + B.x) / 2, A.y + A.h / 2 + off], [(A.x + A.w + B.x) / 2, B.y + B.h / 2 + off], [B.x, B.y + B.h / 2 + off]]);
    }
    if (vertical) {
      ring(A.x + A.w / 2, A.y + A.h + 50, "x");
      const lx = A.x + A.w / 2 + spread + 30;
      under(lx, label(lx, A.y + A.h + 40, false) + 6);
    } else {
      const mid = A.y + A.h / 2, gap = spread + 22;
      ring(A.x + A.w + Math.min(60, (B.x - A.x - A.w) / 4), mid, "y");
      label(A.x + A.w + 18, mid - gap, true);
      under(A.x + A.w + 18, mid + gap);
    }
  };
  // the start's cables per appliance: the path's first, then the others
  const byAppliance = new Map<string, HostCable[]>();
  for (const c of [...cables, ...others]) byAppliance.set(c.appliance.id, [...(byAppliance.get(c.appliance.id) ?? []), c]);
  const OFF = "#a1a1aa";
  for (const [aid, cs] of byAppliance) {
    const on = cs.filter((c) => !offIds.has(c.port.id));
    const lag = on.length === cs.length && isBond(cs);
    const to = (c: HostCable) => `${c.ifName} → ${c.port.role === "mgmt" && !c.port.label ? "MGMT" : portTag(c.port)}`;
    join(
      "host", aid,
      cs.map((c) => cableCol.get(c.port.id) ?? OFF),
      cs.map((c) => (offIds.has(c.port.id) ? i18n.t("infrastructure:path.offPath", { cable: to(c) }) : to(c))),
      lag ? i18n.t("infrastructure:path.bondLinks", { count: cs.length }) : !on.length ? "" : on.length === 1 && on[0].vlan != null ? `VLAN ${on[0].vlan}` : "",
      lag, false, cs.map((c) => offIds.has(c.port.id)),
    );
  }
  // through the air (#363): a dashed hop to each AP, the SSID on it
  if (air) {
    const k = vlanColor(answer.vlan);
    for (const ap of air.aps) join("host", ap.id, [k], [`${air.iface.label} · ${air.ssid}`], i18n.t("infrastructure:path.overTheAir"), false, true);
  }
  for (const e of edges) {
    if (!e.ports.length) {
      join(e.from, e.to, [COL.appl], [i18n.t("infrastructure:path.wirelessUplink")], i18n.t("infrastructure:path.overTheAir"), false, true);
      continue;
    }
    // a LAG only when recorded: both ports of every link in an appliance bond
    const lag = e.ports.length > 1 && e.ports.every(([p, q]) => p.bond_id && q.bond_id);
    join(e.from, e.to, e.ports.map(([p]) => cableCol.get(p.id)!), e.ports.map(([p, q]) => `${portTag(p)} ⇄ ${portTag(q)}`), lag ? i18n.t("infrastructure:path.lagLinks", { count: e.ports.length }) : e.ports.length > 1 ? i18n.t("infrastructure:path.links", { count: e.ports.length }) : "uplink", lag);
  }
  nets.forEach((wc, k) =>
    nets.length > 1
      ? join(router!.id, `net${k}`, wc.ports.map(() => COL.mute), [], "", false, true)
      : join(router!.id, `net${k}`, wc.ports.map(() => COL.mute), wc.ports.map((w) => portTag(w, "WAN ")), (wc.uplink && uplinkSpeed(wc.uplink)) || i18n.t("infrastructure:path.toProvider"), false, true),
  );
  if (!cables.length && !air?.aps.length) {
    const b = box.get("host")!;
    d.text({ x: vertical ? b.x : b.x + b.w + 60, y: vertical ? b.y + b.h + 60 : b.y + b.h / 2 - 20, text: answer.note, size: 24, color: COL.mute });
  }

  // the logo + title, in the corner
  const minX = Math.min(...[...box.values()].map((b) => b.x)), minY = Math.min(...[...box.values()].map((b) => b.y));
  d.image(minX, minY - 184, 90);
  d.text({ x: minX + 110, y: minY - 174, text: i18n.t("infrastructure:path.title", { host: h.hostname }), size: 36 });
  d.text({ x: minX + 110, y: minY - 124, text: i18n.t("infrastructure:scene.fromInventory", { facts: s.site.name }), size: 16, color: COL.mute });
  d.sign(minX + 110, minY - 98, 16);
  return answer;
}
