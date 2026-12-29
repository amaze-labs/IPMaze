import type { ApplianceOverview, HostOverview, Network, OverviewPort, Uplink } from "@/api/schemas";
import { airUplink, broadcasts } from "@/lib/appliances";
import { publicAddressesText } from "@/lib/publicAddresses";
import i18n from "@/i18n";
import { isCloudKind } from "@/lib/cloud";
import { drawCloudPath } from "@/lib/infra/cloudPath";
import { advance, applianceKindLabel, cableColor, COL, Drawing, hostKindLabel, limitSub, textW, vlanColor } from "@/lib/infra/draw";
import { speedLimit, type HostCable, type InfraModel, type SiteModel } from "@/lib/infra/model";
import { attach, legOn, lineHosts, nodeOf, onwardRouter, portCables, portCarriers, routerClouds, routerOf, standsOn, type Carriers } from "@/lib/infra/routing";
import { resolvePanel } from "@/lib/panelLayout";
import { cellMark, portTag } from "@/lib/ports";
import { isCellularMedia } from "@/api/schemas";
import { uplinkCloud, uplinkSpeed } from "@/lib/uplinks";

/**
 * The path of ONE host to the Internet: the host (inside the node it runs on
 * when it is a VM), its cables, then — along the recorded appliance links —
 * the shortest way from each appliance it is cabled to up to a router, and
 * the router's WAN: the one that holds the network's gateway (#624) when the
 * cables reach it, else the nearest. Every hop is a real record; when one is missing the path
 * stops there and says so. Of the start's cables, the path is the ones that
 * carry the address (#238); the others are drawn, grey, off the path.
 *
 * A host with no cable whose interface is on a Wi-Fi (#363) goes through the
 * air: a dashed hop labelled with the SSID to the APs it joins, or — joining
 * none in particular — to every AP broadcasting the Wi-Fi on its network's
 * site, then from each AP along its recorded cables as from a switch. No AP
 * is ever picked for it: several are drawn as independent paths. A router
 * with an integrated AP (#630) is one of them, and the end of its way. An AP
 * uplinked to another one over the air (#580) goes on through that one, by a
 * dashed hop; only upwards, since nothing reaches the Internet through what
 * hangs off it — a virtual router's node may, so the way to one goes down too.
 *
 * When the network's router is a virtual appliance (#584, `routing.ts`), the
 * way goes to IT: along the cables to the node it runs on, or over the bridge
 * when both stand on the same node. It stops there, and says so, when the
 * node or the bridge is not recorded. A pair is two paths, as which one is
 * active is not recorded. Beyond a virtual one: its Internet lines (its
 * pair's too), else the router of the one network it goes out through
 * (double NAT), else nothing, said. The path is unrolled, so a switch crossed
 * twice — in to the node and out of it again — is drawn twice, its cables in
 * the same colours.
 *
 * A host with an Internet line of its own (#597) needs none of this: its
 * clouds hang from its box.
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

/** A cable of the start that is not on the path. */
const OFF = "#a1a1aa";
/** Cables that are a recorded host bond: 2+ members of the same one. */
const isBond = (cs: HostCable[]) => cs.length > 1 && cs.every((c) => c.bondId && c.bondId === cs[0].bondId);

/** A network's gateway, printed under the router that holds it. */
interface Gateway { ip: string; vlan: number | null }
/** A virtual appliance's box: the node it runs on, and the ports it is
 *  reached on there. */
interface VirtualBox { a: ApplianceOverview; node: HostOverview | null; on: string; via: Carriers | null; sameNode: boolean }
/** Where a stage of the way starts: what it stands on, its chain down to the
 *  cables, the appliances they lead to. */
interface Origin { key: string; start: HostOverview; via: Carriers | null; firsts: ApplianceOverview[]; leave: () => void }
interface PathCloud { uplink: Uplink | null; tags: string[] }
interface PathNode {
  key: string;
  kind: "host" | "switch" | "router" | "ap" | "virtual" | "internet";
  col: number;
  a?: ApplianceOverview;
  box?: VirtualBox;
  gw?: Gateway | null;
  cloud?: PathCloud;
}
/** `ports`: the cable's ends, its colour's key; none = not a cable. `off`: a
 *  cable of the start that is not on the path (#238). */
interface Wire { ports: string[]; label: string; nic?: string; off?: boolean; color?: string }
interface Link { from: string; to: string; wires: Wire[]; bottom: string; bundle: boolean; dashed: boolean }

const kindOf = (a: ApplianceOverview) => (a.kind === "switch" ? "switch" : a.kind === "router" ? "router" : "ap");
const cablePort = (c: HostCable) => (c.port.role === "mgmt" && !c.port.label ? "MGMT" : portTag(c.port));
type NoteText = typeof import("@/i18n/locales/en/infrastructure.json")["path"]["note"];
type NoteKey = keyof NoteText extends infer K ? (K extends `${infer B}_one` | `${infer B}_other` ? B : K) : never;
const say = (key: NoteKey, values: Record<string, unknown> = {}) => i18n.t(`infrastructure:path.note.${key}`, values) as string;

function hostPath(m: InfraModel, s: SiteModel, h: HostOverview) {
  // a host with a line of its own starts on it: that is its way out
  const ownLines = lineHosts(m, s).find((l) => l.host.id === h.id)?.lines ?? [];
  const direct = ownLines.length > 0;
  const iface = ownLines[0]?.iface ?? h.interfaces.find((i) => i.ip) ?? h.interfaces.find((i) => i.network);
  // the cables that carry the address; when the chain is not recorded, all of
  // them stay on the path, as nothing says which one does
  const me = attach(m, s, h, iface);
  const { node, start, all, via, carried, cables } = me;
  const others = carried.length ? all.filter((c) => !via!.ids.has(c.ifaceId)) : [];
  // no cable: through the air, when an interface of it is on a Wi-Fi (#363)
  const airIface = direct || cables.length || node ? undefined : iface?.wifi ? iface : h.interfaces.find((i) => i.wifi);
  const air = airIface?.wifi
    ? {
        iface: airIface,
        ssid: airIface.wifi.ssid,
        joined: airIface.wifi.aps.length > 0,
        aps: (airIface.wifi.aps.length
          ? airIface.wifi.aps.map((a) => m.applianceById.get(a.id)).filter((a): a is ApplianceOverview => !!a)
          : s.appliances.filter((a) => broadcasts(a) && a.site_id === airIface.network?.site_id && a.wifis.some((w) => w.id === airIface.wifi!.wifi_id))
        ).sort((x, y) => x.name.localeCompare(y.name)),
      }
    : null;
  const addr = air?.iface ?? iface;
  const net = addr?.network ? m.networkById.get(addr.network.id) : undefined;
  const vlan = addr?.network?.vlan ?? null;
  const gatewayOf = (n: Network | undefined): Gateway | null => (n?.gateway ? { ip: n.gateway, vlan: n.vlan ?? null } : null);

  // ---- the boxes and the wires, stage by stage ----------------------------
  const nodes: PathNode[] = [{ key: "host", kind: "host", col: 0 }];
  const links: Link[] = [];
  const add = (n: PathNode) => {
    const old = nodes.find((x) => x.key === n.key);
    if (!old) nodes.push(n);
    else { old.col = Math.max(old.col, n.col); old.gw ??= n.gw; }
  };
  const link = (l: Link) => { if (!links.some((x) => x.from === l.from && x.to === l.to)) links.push(l); };

  // appliance graph of the site (a LAG is several links between one pair)
  // `ports`: null = over the air (#580), from an access point to its upstream,
  // or back from it (`down`)
  const adj = new Map<string, { to: ApplianceOverview; ports: [OverviewPort, OverviewPort] | null; down?: boolean }[]>();
  for (const l of s.links) {
    adj.set(l.a.id, [...(adj.get(l.a.id) ?? []), { to: l.b, ports: [l.aPort, l.bPort] }]);
    adj.set(l.b.id, [...(adj.get(l.b.id) ?? []), { to: l.a, ports: [l.bPort, l.aPort] }]);
  }
  for (const a of s.appliances) {
    const up = s.appliances.find((x) => x.id === airUplink(a)?.id);
    if (!up) continue;
    adj.set(a.id, [...(adj.get(a.id) ?? []), { to: up, ports: null }]);
    adj.set(up.id, [...(adj.get(up.id) ?? []), { to: a, ports: null, down: true }]);
  }
  /** Shortest chain from `a` to an appliance that is a goal (a itself when
   *  it is one); null when none is reachable. `down`: through the access
   *  points uplinked to one on the way as well. */
  const route = (a: ApplianceOverview, goal: (x: ApplianceOverview) => boolean, down = false): ApplianceOverview[] | null => {
    const prev = new Map<string, ApplianceOverview | null>([[a.id, null]]);
    const queue = [a];
    while (queue.length) {
      const cur = queue.shift()!;
      if (goal(cur)) {
        const chain: ApplianceOverview[] = [];
        for (let x: ApplianceOverview | null = cur; x; x = prev.get(x.id) ?? null) chain.unshift(x);
        return chain;
      }
      for (const n of adj.get(cur.id) ?? []) if ((down || !n.down) && !prev.has(n.to.id)) { prev.set(n.to.id, cur); queue.push(n.to); }
    }
    return null;
  };
  const at = (stage: number, a: ApplianceOverview) => `${stage}:${a.id}`;
  /** Chains of appliances into columns after `base`, and their links. */
  const walk = (stage: number, base: number, chains: ApplianceOverview[][]) => {
    for (const ch of chains) ch.forEach((a, i) => add({ key: at(stage, a), kind: kindOf(a), col: base + i + 1, a }));
    for (const ch of chains) for (let i = 0; i + 1 < ch.length; i++) {
      const from = at(stage, ch[i]), to = at(stage, ch[i + 1]);
      const pairs = (adj.get(ch[i].id) ?? []).flatMap((n) => (n.to.id === ch[i + 1].id && n.ports ? [n.ports] : []));
      if (!pairs.length) {
        link({ from, to, wires: [{ ports: [], label: i18n.t("infrastructure:path.wirelessUplink"), color: COL.appl }], bottom: i18n.t("infrastructure:path.overTheAir"), bundle: false, dashed: true });
        continue;
      }
      // a LAG only when recorded: both ports of every link in an appliance bond
      const lag = pairs.length > 1 && pairs.every(([p, q]) => p.bond_id && q.bond_id);
      link({
        from, to,
        wires: pairs.map(([p, q]) => ({ ports: [p.id, q.id], label: `${portTag(p)} ⇄ ${portTag(q)}${limitSub(speedLimit(p, p.peer))}` })),
        bottom: lag ? i18n.t("infrastructure:path.lagLinks", { count: pairs.length }) : pairs.length > 1 ? i18n.t("infrastructure:path.links", { count: pairs.length }) : "uplink",
        bundle: lag, dashed: false,
      });
    }
  };
  /** A box's cables, one link per appliance: out of it, or into it. `net`: the
   *  network the path is on there, when the chain down to the cable is
   *  recorded — a VM's traffic is on its own VLAN, not on its node's. */
  const plug = (stage: number, box: string, cs: HostCable[], net: { vlan?: number | null } | undefined, into = false) => {
    const byAppliance = new Map<string, HostCable[]>();
    for (const c of cs) byAppliance.set(c.appliance.id, [...(byAppliance.get(c.appliance.id) ?? []), c]);
    const off = new Set(box === "host" ? others.map((c) => c.port.id) : []);
    for (const mine of byAppliance.values()) {
      const on = mine.filter((c) => !off.has(c.port.id));
      const lag = on.length === mine.length && isBond(mine);
      const far = at(stage, mine[0].appliance);
      link({
        from: into ? far : box, to: into ? box : far,
        wires: mine.map((c) => {
          const text = into ? `${cablePort(c)} → ${c.ifName}` : `${c.ifName} → ${cablePort(c)}`;
          return off.has(c.port.id)
            ? { ports: [c.port.id], nic: c.ifName, label: i18n.t("infrastructure:path.offPath", { cable: text }), off: true }
            : { ports: [c.port.id], nic: c.ifName, label: text + limitSub(speedLimit(c.port, c.port.peer)) };
        }),
        bottom: lag ? i18n.t("infrastructure:path.bondLinks", { count: mine.length }) : on.length === 1 ? cableVlan(on[0], net) : "",
        bundle: lag, dashed: false,
      });
    }
  };
  const cableVlan = (c: HostCable, net: { vlan?: number | null } | undefined) => {
    const vlan = net && c.vlan != null ? net.vlan : c.vlan;
    return vlan != null ? `VLAN ${vlan}` : "";
  };
  const appliancesOf = (cs: HostCable[]) => [...new Map(cs.map((c) => [c.appliance.id, c.appliance])).values()];
  const firsts = air ? air.aps : appliancesOf(cables);
  /** The first hop of the start: its cables, or the air. */
  const leave = () => {
    if (!air) return plug(0, "host", [...cables, ...others], me.carried.length ? addr?.network ?? undefined : undefined);
    // through the air (#363): a dashed hop to each AP, the SSID on it
    for (const ap of air.aps) link({ from: "host", to: at(0, ap), wires: [{ ports: [], label: `${air.iface.label} · ${air.ssid}`, color: vlanColor(vlan) }], bottom: i18n.t("infrastructure:path.overTheAir"), bundle: false, dashed: true });
  };

  // the Internet clouds, placed last: one per recorded line, whoever shares it
  const clouds: { key: string; from: string; cloud: PathCloud; ports: string[] }[] = [];
  const facts = new Set<string>();
  const applianceOut = (key: string, a: ApplianceOverview) =>
    routerClouds(m, a).forEach((wc) => clouds.push({ key: `net:${wc.uplink?.id ?? a.id}`, from: key, cloud: { uplink: wc.uplink, tags: wc.ports.map((p) => portTag(p, "WAN ")) }, ports: wc.ports.map((p) => p.id) }));

  /** How a virtual appliance is attached to `n`: the port its address there is
   *  on, else — the management one names none — every port that is not a WAN
   *  one. Only recorded chains: `via` is null when its bridge isn't. */
  const attached = (a: ApplianceOverview, n: Network) => {
    const node = nodeOf(m, a);
    const leg = legOn(a, n);
    const ports = leg?.port ? [leg.port] : a.ports.filter((p) => p.role !== "wan");
    const chains = node ? ports.flatMap((p) => portCarriers(node, p) ?? []) : [];
    const via: Carriers | null = chains.length
      ? { names: chains.length === 1 ? chains[0].names : [], walked: new Set(chains.flatMap((c) => [...c.walked])), ids: new Set(chains.flatMap((c) => [...c.ids])) }
      : null;
    const cables = [...new Map(ports.flatMap((p) => portCables(m, s, a, p)).map((c) => [c.port.id, c])).values()];
    const on = [leg?.port ? portTag(leg.port) : null, leg?.ip].filter(Boolean).join(" · ");
    // the VLAN of the path is known only on the port that carries it
    return { node, via, cables, on, net: leg?.port ? n : undefined };
  };

  /** From a box to the routers of `n`; returns the first legs' chains.
   *  `behind`: the virtual routers already on THIS path, so it never turns
   *  back — not on its siblings', which may well go out through the same one. */
  const toRouters = (stage: number, base: number, from: Origin, n: Network, routers: ApplianceOverview[], behind: string[]) => {
    const boxes = routers.map((r) => {
      const mine = r.virtual ? attached(r, n) : null;
      const same = !!mine?.node && mine.node.id === from.start.id;
      // the bridge both are on; when both chains are recorded and share
      // nothing, the way is over the cables even on one node
      const shared = same && mine.via && from.via ? [...mine.via.walked].find((id) => from.via!.walked.has(id)) : undefined;
      // nothing to follow: no node, no bridge, or on one node a start whose
      // own bridge is not recorded
      const stops = !!mine && (!mine.via || (same && !from.via));
      const ends = new Set(mine ? mine.cables.map((c) => c.appliance.id) : [r.id]);
      const chains = stops || shared ? [] : from.firsts.flatMap((f) => { const c = route(f, (a) => ends.has(a.id), !!mine); return c ? [c] : []; });
      return { r, mine, same, stops, bridge: from.start.interfaces.find((i) => i.id === shared)?.label ?? null, chains };
    });
    const leaves = boxes.some((b) => !b.bridge && !(b.stops && b.same)) && from.firsts.length > 0;
    if (!leaves && !boxes.some((b) => b.bridge || (b.stops && b.same))) return [];
    const chains = boxes.flatMap((b) => b.chains);
    // a first appliance no router is reachable from keeps its box
    const loose = leaves ? from.firsts.filter((f) => !chains.some((c) => c[0].id === f.id)).map((f) => [f]) : [];
    walk(stage, base, [...chains, ...loose]);
    if (leaves) from.leave();
    const col = base + 1 + (leaves ? Math.max(1, ...chains.map((c) => c.length)) : 0);
    const names = routers.map((r) => r.name).join(", ");
    // `n` is the start's own network, or one a router before them stands on
    const own = from.key === "host";
    if (routers.length > 1) facts.add(say(own ? "pair" : "onwardPair", { names }));
    for (const b of boxes) {
      const name = b.r.name;
      if (!b.mine) {
        // a box of its own, reached by its cables
        if (!b.chains.length) { facts.add(say("routerNotReached", { name })); continue; }
        add({ key: at(stage, b.r), kind: kindOf(b.r), col: 0, a: b.r, gw: gatewayOf(n) });
        if (routers.length === 1) facts.add(say("onward", { name }));
        applianceOut(at(stage, b.r), b.r);
        continue;
      }
      const key = `v${stage}:${b.r.id}`;
      const node = b.mine.node?.hostname;
      add({ key, kind: "virtual", col, box: { a: b.r, node: b.mine.node, on: b.mine.on, via: b.mine.via, sameNode: b.same }, gw: gatewayOf(n) });
      if (!b.mine.node) facts.add(say("routerNodeUnknown", { name }));
      else if (b.stops) facts.add(b.same ? say("sameNodeNoBridge", { name, node }) : say("routerNoBridge", { name, node }));
      else if (b.bridge) {
        link({ from: from.key, to: key, wires: [{ ports: [], label: b.bridge, color: vlanColor(n.vlan ?? null) }], bottom: "", bundle: false, dashed: false });
        facts.add(say("staysOnNode", { name, node, bridge: b.bridge }));
      } else if (!b.chains.length) facts.add(say("routerNotReached", { name }));
      else {
        const ends = new Set(b.chains.map((c) => c[c.length - 1].id));
        plug(stage, key, b.mine.cables.filter((c) => ends.has(c.appliance.id)), b.mine.net, true);
        if (routers.length === 1) facts.add(own ? say("routedOn", { name, node }) : say("onward", { name }));
      }
      if (links.some((l) => l.to === key)) wayOut(stage + 1, col, key, b.r, behind);
    }
    return chains;
  };

  /** Beyond a virtual router: its lines, else the router it goes on to. Once
   *  per box, whichever of a pair led to it — again only when it moved right,
   *  or every pair on the way would double the work. */
  const seenAt = new Map<string, number>();
  const wayOut = (stage: number, base: number, key: string, r: ApplianceOverview, before: string[]) => {
    if ((seenAt.get(key) ?? -1) >= base) return;
    seenAt.set(key, base);
    const behind = [...before, r.id];
    const own = routerClouds(m, r);
    if (own.some((c) => c.uplink)) return applianceOut(key, r);
    const next = onwardRouter(m, r);
    const routers = next?.routers.filter((x) => !behind.includes(x.id)) ?? [];
    if (!next || !routers.length) {
      if (own.length) applianceOut(key, r);
      else facts.add(say("noWayOut", { name: r.name }));
      return;
    }
    const mine = attached(r, next.network);
    if (!mine.node || !mine.via) { facts.add(say("noWayOut", { name: r.name })); return; }
    const from: Origin = { key, start: mine.node, via: mine.via, firsts: appliancesOf(mine.cables), leave: () => plug(stage, key, mine.cables, mine.net) };
    toRouters(stage, base, from, next.network, routers, behind);
    if (!links.some((l) => l.from === key)) facts.add(say("routerNotReached", { name: routers.map((x) => x.name).join(", ") }));
  };

  const routed = !direct && net ? routerOf(m, net).filter((r) => !isCloudKind(r.kind)) : [];
  // a virtual one, or a pair: the way goes to each. A box alone is found
  // along the cables below
  const holders = routed.length > 1 || routed.some((r) => r.virtual) ? routed : [];
  let chains: ApplianceOverview[][] = [];
  let router: ApplianceOverview | null = null;
  if (direct) {
    for (const l of ownLines) clouds.push({ key: `net:${l.uplink.id}`, from: "host", cloud: { uplink: l.uplink, tags: [l.iface.label] }, ports: [] });
    facts.add(say("itsWayOut"));
    if (h.kind === "virtual" && !node) facts.add(say("itsNodeUnknown"));
  } else if (holders.length) {
    chains = toRouters(0, 0, { key: "host", start, via, firsts, leave }, net!, holders, []);
  } else {
    // the router that holds the gateway, else the nearest one the cables lead
    // to; none reachable: the path ends at the appliance it is cabled to
    const owner = routed[0];
    const nearest = (a: ApplianceOverview) => route(a, (x) => x.kind === "router");
    chains = firsts.map((a) => (owner?.kind === "router" ? route(a, (x) => x.id === owner.id) : null) ?? nearest(a) ?? [a]);
    walk(0, 0, chains);
    leave();
    const col = (a: ApplianceOverview) => nodes.find((n) => n.key === at(0, a))?.col ?? 0;
    router = chains.map((ch) => ch[ch.length - 1]).filter((a) => a.kind === "router").sort((p, q) => col(q) - col(p))[0] ?? null;
    // under the one that holds it, never under another
    for (const n of nodes) if (n.kind === "router") n.gw = net?.gateway && (!owner || n.a?.id === owner.id) ? { ip: net.gateway, vlan } : null;
    if (router) applianceOut(at(0, router), router);
  }
  // an appliance reached only by an off-path cable keeps its box, no chain
  for (const c of others) if (links.some((l) => l.to === at(0, c.appliance) && l.from === "host")) add({ key: at(0, c.appliance), kind: kindOf(c.appliance), col: 1, a: c.appliance });
  const last = Math.max(0, ...nodes.map((n) => n.col));
  const several = new Set(clouds.map((c) => c.key)).size > 1;
  for (const c of clouds) {
    const old = nodes.find((n) => n.key === c.key);
    if (old) old.cloud!.tags = [...new Set([...old.cloud!.tags, ...c.cloud.tags])];
    else nodes.push({ key: c.key, kind: "internet", col: last + 1, cloud: c.cloud });
    // two or more lines: their wires' labels would meet at the router, so
    // each cloud names its WAN port and speed itself
    const wires = (c.ports.length ? c.ports : [""]).map((_, k): Wire => ({ ports: [], label: several ? "" : c.cloud.tags[k] ?? "", color: COL.mute }));
    link({ from: c.from, to: c.key, wires, bottom: several ? "" : (c.cloud.uplink && uplinkSpeed(c.cloud.uplink)) || i18n.t("infrastructure:path.toProvider"), bundle: false, dashed: true });
  }

  // where independent paths first meet: the first appliance of the first
  // chain that every chain reaches, else the one virtual router they all end at
  const meet = chains.length > 1 ? chains[0].find((a) => chains.every((c) => c.some((x) => x.id === a.id)))?.name ?? (holders.length === 1 ? holders[0].name : null) : null;
  // the answer line
  const beyond = router || holders.length ? null : say("noRouterBeyond");
  const bond = isBond(cables);
  const names = via?.names.join(" → ") ?? "";
  const chain = via && carried.length ? (bond ? say("chainBond", { chain: names, members: cables.map((c) => c.ifName).join(" + ") }) : names) : null;
  const airNote = (aps: string) => say(air!.joined ? "airJoins" : "airAny", { ssid: air!.ssid, aps, count: air!.aps.length });
  // cabled to other hosts alone (#667): nothing records that one of them
  // passes its traffic on, so the path stops here
  const toHosts = start.interfaces.flatMap((i) => (i.cabled_to?.kind === "host" ? [`${i.cabled_to.hostname} · ${i.cabled_to.interface}`] : []));
  const cabled = links.some((l) => l.from === "host" && l.wires.some((w) => w.nic));
  const base = direct || (holders.length && !air && cables.length && !cabled)
    ? null
    : air
      ? say("end", {
          text: [
            air.aps.length ? airNote(air.aps.map((a) => a.name).join(", ")) : say("airNoAp", { ssid: air.ssid }),
            firsts.length > 1 && meet ? say("meetAt", { name: meet }) : null,
            air.aps.length ? beyond : null,
          ]
            .filter(Boolean)
            .join(" · "),
        })
      : !cables.length
        ? links.length
          ? null
          : h.kind === "virtual" && !node
            ? say("nodeUnknown")
            : toHosts.length
              ? say("hostCable", { to: toHosts.join(", ") })
              : say("noCable")
        : firsts.length > 1
          ? meet
            ? say("independentMeet", { count: firsts.length, name: meet })
            : say("independent", { count: firsts.length })
          : say("end", {
              text: [
                chain
                  ? !others.length
                    ? say("through", { chain })
                    : say(node ? "throughShareNode" : "throughShare", { chain, n: cables.length, count: all.length })
                  : say(node ? (bond ? "linksNodeBond" : "linksNode") : bond ? "linksBond" : "links", { count: cables.length }),
                !chain && cables.length > 1 ? say("whichCarries") : null,
                beyond,
              ]
                .filter(Boolean)
                .join(" · "),
            });
  // A line often has no address of its own on the interface: then the line's
  // public one, else the first the host holds.
  const other = direct && !addr?.ip && addr?.addressing !== "dhcp" ? h.interfaces.find((i) => i.ip) : undefined;
  const shown = direct && !addr?.ip ? publicAddressesText(ownLines[0].uplink.public_addresses) || (other && `${other.ip}/${other.network?.subnet.split("/")[1] ?? ""}`) : undefined;
  const answer: PathAnswer = {
    host: h,
    node,
    ip: addr?.ip
      ? `${addr.ip}/${net?.subnet.split("/")[1] ?? ""}`
      : addr?.addressing === "dhcp"
        ? i18n.t("infrastructure:path.dhcpOn", { subnet: net?.subnet ?? "" })
        : shown ?? i18n.t("infrastructure:path.noAddress"),
    vlan,
    gateway: net?.gateway ?? null,
    // only of a path that gets there
    hops: nodes.some((n) => n.cloud) ? Math.max(...nodes.flatMap((n) => (n.cloud ? [n.col] : []))) : null,
    note: [base, ...facts].filter(Boolean).join(" "),
  };
  return { answer, start, cables, others, chain: via && carried.length ? via.names : null, nodes, links };
}

/** A machine of a cloud site with nothing of ours to follow (#717): no cable,
 *  no Wi-Fi, no line of its own. */
const inProviderNetwork = (m: InfraModel, s: SiteModel, h: HostOverview) =>
  s.site.cloud &&
  !h.interfaces.some((i) => i.uplink || i.wifi) &&
  !s.hostCables.some((c) => c.host.id === (standsOn(m, h) ?? h).id);

/** An access point's uplink over the air (#580), said in its box. */
const airText = (a: ApplianceOverview) => {
  const up = airUplink(a);
  return up ? i18n.t("infrastructure:cabling.airUplink", { name: up.name }) : null;
};

export function drawPath(d: Drawing, m: InfraModel, s: SiteModel, h: HostOverview, vertical: boolean) {
  if (inProviderNetwork(m, s, h)) return drawCloudPath(d, m, s, h, vertical);
  const { answer, start, cables, others, chain, nodes: path, links } = hostPath(m, s, h);
  // one Internet per recorded line (#361), else one for every WAN
  const severalNets = path.filter((n) => n.cloud).length > 1;
  const cloudSub = (c: PathCloud) => {
    const look = c.uplink ? uplinkCloud(c.uplink) : null;
    return severalNets ? [c.tags.join(" · "), look?.sub, c.uplink ? uplinkSpeed(c.uplink) : null].filter(Boolean).join(" · ") : look?.sub;
  };
  const gatewayText = (g: Gateway) => (g.vlan != null ? i18n.t("infrastructure:path.gatewayVlan", { gw: g.ip, vlan: g.vlan }) : i18n.t("infrastructure:path.gateway", { gw: g.ip }));
  // node widths fit their longest name
  const appls = path.flatMap((n) => (n.a ? [n.a] : []));
  const applW = Math.max(0, ...appls.map((a) => Math.max(textW(a.name, 34), textW(a.model ?? "", 17), textW(airText(a) ?? "", 17)) + 50));
  const gwW = Math.max(0, ...path.map((n) => (n.gw ? textW(gatewayText(n.gw), 17) + 80 : 0)));
  const virtualVia = (b: VirtualBox) => (b.node && b.via?.names.length ? `${i18n.t("infrastructure:path.via")}${b.via.names.join(" → ")}` : "");
  const virtualName = (b: VirtualBox) => `${b.a.name} · ${applianceKindLabel(b.a.kind)}`;
  const W = {
    host: Math.max(380, textW(h.hostname, answer.node ? 26 : 32) + 80, answer.node ? textW(answer.node.hostname, 32) + 50 : 0, textW(answer.ip, 22) + 50),
    switch: Math.max(540, applW),
    router: Math.max(400, applW, gwW),
    ap: Math.max(360, applW),
    virtual: Math.max(400, gwW, ...path.flatMap((n) => (n.box ? [textW(virtualName(n.box), 26) + 80, textW(n.box.on, 16) + 80, textW(n.box.node?.hostname ?? "", 32) + 50, textW(virtualVia(n.box), 14) + 90] : []))),
    internet: Math.max(300, ...path.map((n) => { const t = n.cloud && cloudSub(n.cloud); return t ? textW(t, 14) + 70 : 0; })),
  };
  // a router draws its panel (when it has ports) and its gateway under it
  const routerPanel = appls.some((a) => a.kind === "router" && a.ports.length > 0);
  // an access point says its uplink over the air, and draws its panel unless
  // that is all there is to say (nothing of it holds a cable of the path)
  const lit = new Set(links.flatMap((l) => l.wires.flatMap((w) => w.ports)));
  const showsPanel = (a: ApplianceOverview) => a.ports.length > 0 && (!airUplink(a) || a.ports.some((p) => lit.has(p.id)));
  const apH = Math.max(180, ...appls.filter((a) => a.kind === "ap").map((a) => 128 + (airUplink(a) ? 30 : 0) + (showsPanel(a) ? 98 : 0)));
  const H = { host: answer.node ? 300 : 190, switch: 230, router: Math.max(200, 128 + (routerPanel ? 98 : 0) + (path.some((n) => n.kind === "router" && n.gw) ? 76 : 0)), ap: apH, virtual: 296, internet: 150 } as const;
  const STEP = 300;
  // each column's boxes one under the other, in the order they were found
  const inColumn = new Map<number, number>();
  const nodes = path.map((n) => {
    const row = inColumn.get(n.col) ?? 0;
    inColumn.set(n.col, row + 1);
    return { ...n, row };
  });
  const maxCol = Math.max(...nodes.map((n) => n.col));
  // a box joined to several of the next column: each label sits by the box it
  // leads to, past the turn, or they would all be written on one spot
  const colOf = new Map(nodes.map((n) => [n.key, n.col]));
  const next = (l: Link) => colOf.get(l.to)! - colOf.get(l.from)! === 1;
  const labelled = (l: Link) => Math.max(textW(l.bottom, 15), ...l.wires.map((w) => textW(w.label, 17)));
  const fans = (l: Link) => {
    const out = links.filter((x) => x.from === l.from && next(x));
    return next(l) && new Set(out.map((x) => x.to)).size > 1 && out.some((x) => labelled(x) > 0);
  };
  const TURN = 40;
  // columns of the chain: x (or y, vertical) of each column
  const colAt: number[] = [];
  for (let c = 0, at = 0; c <= maxCol; c++) {
    colAt.push(at);
    const inCol = nodes.filter((n) => n.col === c);
    const fan = vertical ? 0 : Math.max(0, ...links.filter((l) => colOf.get(l.from) === c && fans(l)).map((l) => TURN + labelled(l) + 40));
    at += Math.max(0, ...inCol.map((n) => (vertical ? H : W)[n.kind])) + Math.max(STEP, fan);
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
  const paint = (ports: string[]) => {
    if (!ports.length || ports.some((p) => cableCol.has(p))) return;
    const k = cableColor(nth++);
    ports.forEach((p) => cableCol.set(p, k));
  };
  const fromHost = links.filter((l) => l.from === "host").flatMap((l) => l.wires);
  const drawn = new Set(fromHost.flatMap((w) => w.ports));
  for (const c of cables) if (drawn.has(c.port.id)) paint([c.port.id]);
  for (const l of links) for (const w of l.wires) if (!w.off) paint(w.ports);
  const colorOf = (w: Wire) => w.color ?? (w.off ? OFF : cableCol.get(w.ports[0]) ?? COL.mute);
  /** The NICs of a box, each in the colour of its cable on the path. */
  const nicColors = (key: string) =>
    new Map(links.filter((l) => l.from === key || l.to === key).flatMap((l) => l.wires.flatMap((w): [string, string][] => (w.nic && !w.off ? [[w.nic, colorOf(w)]] : []))));
  const nicCol = nicColors("host");
  // the start's other cables: drawn, off the path
  const offIds = new Set(fromHost.filter((w) => w.off).flatMap((w) => w.ports));
  /** Texts side by side on one line, each in its own colour. */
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
      x += advance(text, size);
    }
  };
  const nics = (names: string[]): [string, string][] =>
    names.flatMap((n, i): [string, string][] => [...(i ? [[" · ", COL.mute] as [string, string]] : []), [n, nicCol.get(n) ?? COL.mute]]);
  /** An appliance's panel, each port on the path in its cable's colour. */
  const panelAt = (key: string, a: ApplianceOverview, x: number, y: number, w: number) => {
    // the ports of THIS hop: an appliance crossed twice lights each time its own
    const mine = links.filter((l) => l.from === key || l.to === key);
    const lit = new Set(mine.flatMap((l) => l.wires.flatMap((w) => (w.off ? [] : w.ports))));
    const wanIds = new Set(mine.some((l) => l.from === key && l.to.startsWith("net:")) ? a.ports.filter((p) => p.role === "wan").map((p) => p.id) : []);
    const colorAt = (id: string) => (lit.has(id) ? cableCol.get(id) : undefined);
    const panel = resolvePanel(a.ports, a.panel_layout);
    const xs: number[] = [];
    let cx = x + 30;
    panel.tracks.forEach((t) => { xs.push(cx); cx += t === "gap" ? 9 : t === "cell" ? 30 : t === "cage" ? 18 : 16; });
    d.rect({ x: x + 22, y, width: Math.min(w - 44, cx - x - 14), height: 44, strokeColor: "#a1a1aa", backgroundColor: "#f4f4f5" });
    for (const c of panel.cells) {
      const isWan = wanIds.has(c.port.id);
      const k = colorAt(c.port.id) ?? (isWan ? COL.mute : null);
      const off = offIds.has(c.port.id);
      const look = { x: xs[c.col - 1], y: c.span ? y + 15 : y + 6 + (c.row - 1) * 16, height: 12, strokeColor: isWan ? COL.wan : k ?? "#a1a1aa", backgroundColor: k ?? (off ? COL.hair : COL.white), strokeWidth: k ? 2 : 1 };
      // a cellular modem (#361): a pill
      if (isCellularMedia(c.port.media)) d.ellipse({ ...look, width: 26 });
      else d.rect({ ...look, width: 14 });
    }
    const on = a.ports.filter((p) => lit.has(p.id) || wanIds.has(p.id));
    // a router's own radio (#630) reaches it through no port
    if (on.length || !a.integrated_ap) run(x + 22, y + 66, [[i18n.t("infrastructure:path.portsOnPath"), COL.mute], ...on.flatMap((p, i): [string, string][] => [
      ...(i ? [[", ", COL.mute] as [string, string]] : []),
      [p.role === "mgmt" ? "MGMT" : cellMark(p), colorAt(p.id) ?? COL.mute],
    ])], 17);
  };

  for (const n of nodes) {
    const { x, y, w, h: hh } = box.get(n.key)!;
    if (n.cloud) {
      const look = n.cloud.uplink ? uplinkCloud(n.cloud.uplink) : null;
      d.cloud(x + w / 2, y, cloudSub(n.cloud), { w, h: hh, size: 32, wired: false, title: look?.title, faint: look?.faint });
      continue;
    }
    const gateway = (gw: Gateway, gy: number) => {
      d.rect({ x: x + 22, y: gy, width: w - 44, height: 56, strokeColor: COL.net, backgroundColor: "#eef2ff" });
      d.text({ x: x + 36, y: gy + 16, text: gatewayText(gw), size: 17, color: COL.net });
    };
    // a virtual appliance (#584), inside its node; it has no front panel
    if (n.box) {
      const { a, node, on, via, sameNode } = n.box;
      d.rect({ x, y, width: w, height: hh, strokeColor: COL.appl, backgroundColor: COL.white, strokeWidth: 2, strokeStyle: node ? "solid" : "dashed" });
      if (node) {
        d.text({ x: x + 22, y: y + 16, text: node.hostname, size: 32, link: `/hosts/${node.id}` });
        d.text({ x: x + 22, y: y + 58, text: sameNode ? i18n.t("infrastructure:path.sameNode") : i18n.t("infrastructure:path.physicalNode"), size: 16, color: COL.mute });
      } else d.text({ x: x + 22, y: y + 32, text: i18n.t("infrastructure:scene.nodeUnknown"), size: 20, color: COL.mute });
      d.rect({ x: x + 22, y: y + 90, width: w - 44, height: 110, strokeColor: COL.appl, backgroundColor: COL.applBg, strokeWidth: 2 });
      d.text({ x: x + 40, y: y + 102, text: virtualName(n.box), size: 26, link: `/appliances/${a.id}` });
      d.text({ x: x + 40, y: y + 140, text: on || i18n.t("infrastructure:path.noAddress"), size: 16, color: COL.mute });
      const nic = nicColors(n.key);
      if (node && !via) d.text({ x: x + 40, y: y + 166, text: i18n.t("infrastructure:path.bridgeNotRecorded"), size: 14, color: COL.mute });
      else if (node && via?.names.length) run(x + 40, y + 166, [[i18n.t("infrastructure:path.via"), COL.mute], ...via.names.flatMap((v, i): [string, string][] => [...(i ? [[" → ", COL.mute] as [string, string]] : []), [v, nic.get(v) ?? COL.mute]])], 14);
      if (n.gw) gateway(n.gw, y + 220);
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
    const a = n.a!;
    d.rect({ x, y, width: w, height: hh, strokeColor: COL.appl, backgroundColor: COL.applBg, strokeWidth: 2 });
    d.text({ x: x + 22, y: y + 16, text: a.name, size: 34, link: `/appliances/${a.id}` });
    d.text({ x: x + 22, y: y + 62, text: a.model ?? applianceKindLabel(a.kind), size: 17, color: COL.mute });
    let ry = y + 108;
    const over = airText(a);
    if (over) { d.text({ x: x + 22, y: ry - 6, text: over, size: 17, color: COL.appl }); ry += 30; }
    if (showsPanel(a)) { panelAt(n.key, a, x, ry, w); ry += 98; }
    if (a.kind === "router" && n.gw) gateway(n.gw, ry);
  }

  // ---- links ------------------------------------------------------------------
  const lowest = Math.max(...[...box.values()].map((b) => b.y + b.h));
  const rightmost = Math.max(...[...box.values()].map((b) => b.x + b.w));
  let low = 0;
  // `dim`: per wire, a cable of the start that is not on the path (#238)
  const join = (l: Link) => {
    const { from, to, bottom, bundle, dashed } = l;
    const colors = l.wires.map(colorOf), dim = l.wires.map((w) => !!w.off);
    const lines = l.wires.some((w) => w.label) ? l.wires.map((w) => w.label) : [];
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
    // where the wire turns: half way, past the labels written before the turn
    const fan = fans(l), end = A.x + A.w;
    const written = Math.max(...links.filter((x) => x.to === to && next(x)).map((x) => { const a = box.get(x.from)!; return a.x + a.w + 18 + labelled(x) + 14; }));
    const turn = fan ? end + TURN : Math.max((end + B.x) / 2, Math.min(written, B.x - 30));
    for (let k = 0; k < wires; k++) {
      const off = (k - (wires - 1) / 2) * 16;
      wire(k, vertical
        ? [[A.x + A.w / 2 + off, A.y + A.h], [A.x + A.w / 2 + off, (A.y + A.h + B.y) / 2], [B.x + B.w / 2 + off, (A.y + A.h + B.y) / 2], [B.x + B.w / 2 + off, B.y]]
        : [[A.x + A.w, A.y + A.h / 2 + off], [turn, A.y + A.h / 2 + off], [turn, B.y + B.h / 2 + off], [B.x, B.y + B.h / 2 + off]]);
    }
    if (vertical) {
      ring(A.x + A.w / 2, A.y + A.h + 50, "x");
      const lx = (fan ? B.x + B.w / 2 : A.x + A.w / 2) + spread + 30;
      under(lx, label(lx, fan ? (A.y + A.h + B.y) / 2 + 20 : A.y + A.h + 40, false) + 6);
    } else {
      const mid = fan ? B.y + B.h / 2 : A.y + A.h / 2, gap = spread + 22;
      const lx = (fan ? turn : end) + 18;
      ring(fan ? B.x - 30 : end + Math.min(60, (B.x - end) / 4), mid, "y");
      label(lx, mid - gap, true);
      under(lx, mid + gap);
    }
  };
  links.forEach(join);
  if (!links.length) {
    // beside the host when it stands alone, else under every box: a router can
    // be drawn with nothing recorded between the two
    const b = box.get("host")!, alone = box.size === 1;
    const under = Math.max(...[...box.values()].map((o) => o.y + o.h)) + 60;
    d.text({ x: vertical || !alone ? b.x : b.x + b.w + 60, y: vertical || !alone ? under : b.y + b.h / 2 - 20, text: answer.note, size: 24, color: COL.mute });
  }

  // the logo + title, in the corner
  const minX = Math.min(...[...box.values()].map((b) => b.x)), minY = Math.min(...[...box.values()].map((b) => b.y));
  d.image(minX, minY - 184, 90);
  d.text({ x: minX + 110, y: minY - 174, text: i18n.t("infrastructure:path.title", { host: h.hostname }), size: 36 });
  d.text({ x: minX + 110, y: minY - 124, text: i18n.t("infrastructure:scene.fromInventory", { facts: s.site.name }), size: 16, color: COL.mute });
  d.sign(minX + 110, minY - 98, 16);
  return answer;
}
