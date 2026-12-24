import type { ApplianceOverview, HostOverview, HostOverviewInterface, Network, OverviewPort, Uplink } from "@/api/schemas";
import { airUplink } from "@/lib/appliances";
import { publicAddressesText } from "@/lib/publicAddresses";
import i18n from "@/i18n";
import { applianceKindLabel, cableColor, COL, Drawing, hostKindLabel, textW, vlanColor } from "@/lib/infra/draw";
import type { HostCable, InfraModel, SiteModel } from "@/lib/infra/model";
import { attach, ifaceOn, onwardRouter, routerLines, routerOf, standsOn, type Attachment, type RouterLine } from "@/lib/infra/routing";
import { resolvePanel } from "@/lib/panelLayout";
import { cellMark, portTag } from "@/lib/ports";
import { isCellularMedia } from "@/api/schemas";
import { uplinkCloud, uplinkSpeed, wanClouds } from "@/lib/uplinks";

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
 * is ever picked for it: several are drawn as independent paths. An AP
 * uplinked to another one over the air (#580) goes on through that one, by a
 * dashed hop; only upwards, since nothing reaches the Internet through what
 * hangs off it — a router host may, so the way to one goes down too.
 *
 * When the host's network is routed by a router host (#598, `routing.ts`),
 * the way goes to IT: along the cables to the node it runs on, or over the
 * bridge when both stand on the same node; a pair is two paths, as which one
 * is active is not recorded. Beyond it: its Internet lines, else the router
 * of the one network it goes out through (double NAT), else nothing, said.
 * The path is unrolled, so a switch crossed twice — in to the node and out
 * of it again — is drawn twice, its cables in the same colours.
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
/** A router host's box: how it is attached to the network it was reached on. */
interface RouterBox { h: HostOverview; at: Attachment; iface: HostOverviewInterface | undefined; sameNode: boolean }
interface PathCloud { uplink: Uplink | null; tags: string[] }
interface PathNode {
  key: string;
  kind: "host" | "switch" | "router" | "ap" | "vrouter" | "internet";
  col: number;
  a?: ApplianceOverview;
  box?: RouterBox;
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
  // a router host starts on its way out: its line, else the network of the
  // router it goes on to
  const linesOf = (r: HostOverview): RouterLine[] => {
    const here = routerLines(m, r, s);
    return here.length ? here : routerLines(m, r);
  };
  const isRouter = h.role === "router";
  const ownLines = isRouter ? linesOf(h) : [];
  const ownNext = isRouter && !ownLines.length ? onwardRouter(m, h) : null;
  const iface =
    (isRouter ? ownLines[0]?.iface ?? (ownNext ? ifaceOn(h, ownNext.network) : undefined) : undefined) ??
    h.interfaces.find((i) => i.ip) ??
    h.interfaces.find((i) => i.network);
  // the cables that carry the address; when the chain is not recorded, all of
  // them stay on the path, as nothing says which one does
  const me = attach(m, s, h, iface);
  const { node, start, all, via, carried, cables } = me;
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
        wires: pairs.map(([p, q]) => ({ ports: [p.id, q.id], label: `${portTag(p)} ⇄ ${portTag(q)}` })),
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
            : { ports: [c.port.id], nic: c.ifName, label: text };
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
    wanClouds(a).forEach((wc) => clouds.push({ key: `net:${wc.uplink?.id ?? a.id}`, from: key, cloud: { uplink: wc.uplink, tags: wc.ports.map((p) => portTag(p, "WAN ")) }, ports: wc.ports.map((p) => p.id) }));

  /** From a box to the router hosts of `n`; returns the first legs' chains.
   *  `behind`: the router hosts already on THIS path, so it never turns back
   *  — not on its siblings', which may well go out through the same one. */
  const toHosts = (stage: number, base: number, from: { key: string; at: Attachment; firsts: ApplianceOverview[]; leave: () => void }, n: Network, hosts: HostOverview[], behind: string[]) => {
    const boxes = hosts.map((r) => {
      const on = ifaceOn(r, n);
      const mine = attach(m, s, r, on);
      const known = !!standsOn(m, r);
      const same = known && mine.start.id === from.at.start.id;
      // the bridge both are on; when both chains are recorded and share
      // nothing, the way is over the cables even on one node
      const shared = same && mine.via && from.at.via ? [...mine.via.walked].find((id) => from.at.via!.walked.has(id)) : undefined;
      const stays = same && (!!shared || !mine.via || !from.at.via);
      const ends = new Set(mine.cables.map((c) => c.appliance.id));
      const ways = known && !stays ? from.firsts.flatMap((f) => route(f, (a) => ends.has(a.id), true) ?? []).length : 0;
      const chains = ways ? from.firsts.map((f) => route(f, (a) => ends.has(a.id), true)) : [];
      return { r, iface: on, mine, known, same, stays, bridge: mine.start.interfaces.find((i) => i.id === shared)?.label ?? null, chains };
    });
    const leaves = boxes.some((b) => !b.stays) && from.firsts.length > 0;
    if (!leaves && !boxes.some((b) => b.stays)) return [];
    const chains = boxes.flatMap((b) => b.chains.filter((c): c is ApplianceOverview[] => !!c));
    // a first appliance no router host is reachable from keeps its box
    const loose = leaves ? from.firsts.filter((f) => !chains.some((c) => c[0].id === f.id)).map((f) => [f]) : [];
    walk(stage, base, [...chains, ...loose]);
    if (leaves) from.leave();
    const col = base + 1 + (leaves ? Math.max(1, ...chains.map((c) => c.length)) : 0);
    const names = hosts.map((r) => r.hostname).join(", ");
    // `n` is the start's own network, or one a router before them stands on
    const own = !isRouter && from.key === "host";
    if (hosts.length > 1) facts.add(say(own ? "pair" : "onwardPair", { names }));
    for (const b of boxes) {
      const key = `r${stage}:${b.r.id}`;
      add({ key, kind: "vrouter", col, box: { h: b.r, at: b.mine, iface: b.iface, sameNode: b.stays }, gw: gatewayOf(n) });
      const name = b.r.hostname;
      if (b.stays) {
        link({ from: from.key, to: key, wires: [{ ports: [], label: b.bridge ?? i18n.t("infrastructure:path.sameNode"), color: vlanColor(n.vlan ?? null) }], bottom: b.bridge ? "" : i18n.t("infrastructure:path.bridgeNotRecorded"), bundle: false, dashed: !b.bridge });
        facts.add(b.bridge ? say("staysOnNode", { name, node: b.mine.start.hostname, bridge: b.bridge }) : say("sameNodeNoBridge", { name, node: b.mine.start.hostname }));
      } else if (!b.known) facts.add(say("routerNodeUnknown", { name }));
      else if (!b.chains.some(Boolean)) facts.add(say("routerNotReached", { name }));
      else {
        const ends = new Set(b.chains.flatMap((c) => (c ? [c[c.length - 1].id] : [])));
        plug(stage, key, b.mine.cables.filter((c) => ends.has(c.appliance.id)), b.mine.carried.length ? n : undefined, true);
        if (hosts.length === 1) facts.add(!own ? say("onward", { name }) : b.mine.node ? say("routedOn", { name, node: b.mine.node.hostname }) : say("routedBy", { name }));
      }
      if (links.some((l) => l.to === key)) wayOut(stage + 1, col, key, b.r, behind);
    }
    return chains;
  };

  /** Beyond a router host: its lines, else the router it goes on to. Once per
   *  box, whichever of a pair led to it — again only when it moved right, or
   *  every pair on the way would double the work. */
  const seenAt = new Map<string, number>();
  const wayOut = (stage: number, base: number, key: string, r: HostOverview, before: string[]) => {
    if ((seenAt.get(key) ?? -1) >= base) return;
    seenAt.set(key, base);
    const behind = [...before, r.id];
    const lines = linesOf(r);
    if (lines.length) {
      for (const l of lines) clouds.push({ key: `net:${l.uplink.id}`, from: key, cloud: { uplink: l.uplink, tags: l.iface ? [l.iface.label] : [] }, ports: [] });
      return;
    }
    const next = onwardRouter(m, r);
    const hosts = next?.router.hosts.filter((x) => !behind.includes(x.id)) ?? [];
    if (!next || (!next.router.appliance && !hosts.length)) { facts.add(say("noWayOut", { name: r.hostname })); return; }
    const mine = key === "host" ? me : attach(m, s, r, ifaceOn(r, next.network));
    const out = appliancesOf(mine.cables);
    const from = { key, at: mine, firsts: out, leave: key === "host" ? leave : () => plug(stage, key, mine.cables, mine.carried.length ? next.network : undefined) };
    if (!next.router.appliance) {
      toHosts(stage, base, from, next.network, hosts, behind);
      if (!links.some((l) => l.from === key)) facts.add(say("routerNotReached", { name: hosts.map((x) => x.hostname).join(", ") }));
      return;
    }
    const goal = next.router.appliance;
    const chains = out.flatMap((f) => { const c = route(f, (a) => a.id === goal.id); return c ? [c] : []; });
    if (!chains.length) { facts.add(say("routerNotReached", { name: goal.name })); return; }
    walk(stage, base, [...chains, ...out.filter((f) => !chains.some((c) => c[0].id === f.id)).map((f) => [f])]);
    from.leave();
    add({ key: at(stage, goal), kind: "router", col: 0, gw: gatewayOf(next.network) });
    facts.add(say("onward", { name: goal.name }));
    applianceOut(at(stage, goal), goal);
  };

  const routed = !isRouter && net ? routerOf(m, net) : null;
  const holders = routed?.hosts ?? [];
  let chains: ApplianceOverview[][] = [];
  let router: ApplianceOverview | null = null;
  if (isRouter) {
    if (h.kind === "virtual" && !node && !ownLines.length && ownNext) facts.add(say("nodeUnknown"));
    else {
      wayOut(0, 0, "host", h, []);
      if (h.kind === "virtual" && !node) facts.add(say("itsNodeUnknown"));
    }
    if (links.length || clouds.length) {
      const rest = [...facts];
      facts.clear();
      [say("itsWayOut"), ...rest].forEach((f) => facts.add(f));
    }
  } else if (holders.length) {
    chains = toHosts(0, 0, { key: "host", at: me, firsts, leave }, net!, holders, [h.id]);
  } else {
    // the router that holds the gateway, else the nearest one the cables lead
    // to; none reachable: the path ends at the appliance it is cabled to
    const owner = routed?.appliance;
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
  // chain that every chain reaches, else the one router host they all end at
  const meet = chains.length > 1 ? chains[0].find((a) => chains.every((c) => c.some((x) => x.id === a.id)))?.name ?? (holders.length === 1 ? holders[0].hostname : null) : null;
  // the answer line
  const beyond = router || holders.length ? null : say("noRouterBeyond");
  const bond = isBond(cables);
  const names = via?.names.join(" → ") ?? "";
  const chain = via && carried.length ? (bond ? say("chainBond", { chain: names, members: cables.map((c) => c.ifName).join(" + ") }) : names) : null;
  const airNote = (aps: string) => say(air!.joined ? "airJoins" : "airAny", { ssid: air!.ssid, aps, count: air!.aps.length });
  const cabled = links.some((l) => l.from === "host" && l.wires.some((w) => w.nic));
  const base = isRouter || (holders.length && !air && cables.length && !cabled)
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
  // A router's line often has no address of its own on the interface: then
  // the line's public one, else the first the router holds.
  const own = isRouter && !addr?.ip && addr?.addressing !== "dhcp" ? h.interfaces.find((i) => i.ip) : undefined;
  const shown = isRouter && !addr?.ip ? publicAddressesText(ownLines[0]?.uplink.public_addresses ?? []) ?? (own && `${own.ip}/${own.network?.subnet.split("/")[1] ?? ""}`) : undefined;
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

/** An access point's uplink over the air (#580), said in its box. */
const airText = (a: ApplianceOverview) => {
  const up = airUplink(a);
  return up ? i18n.t("infrastructure:cabling.airUplink", { name: up.name }) : null;
};

export function drawPath(d: Drawing, m: InfraModel, s: SiteModel, h: HostOverview, vertical: boolean) {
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
  const vrouterVia = (b: RouterBox) => (b.at.via && b.at.node ? `${i18n.t("infrastructure:path.via")}${b.at.via.names.join(" → ")}` : "");
  const W = {
    host: Math.max(380, textW(h.hostname, answer.node ? 26 : 32) + 80, answer.node ? textW(answer.node.hostname, 32) + 50 : 0, textW(answer.ip, 22) + 50),
    switch: Math.max(540, applW),
    router: Math.max(400, applW, gwW),
    ap: Math.max(360, applW),
    vrouter: Math.max(400, gwW, ...path.flatMap((n) => (n.box ? [textW(n.box.h.hostname, n.box.h.kind === "virtual" ? 26 : 32) + 130, textW(n.box.at.start.hostname, 32) + 50, textW(vrouterVia(n.box), 14) + 90] : []))),
    internet: Math.max(300, ...path.map((n) => { const t = n.cloud && cloudSub(n.cloud); return t ? textW(t, 14) + 70 : 0; })),
  };
  // a router draws its panel (when it has ports) and its gateway under it
  const routerPanel = appls.some((a) => a.kind === "router" && a.ports.length > 0);
  // an access point says its uplink over the air, and draws its panel unless
  // that is all there is to say (nothing of it holds a cable of the path)
  const lit = new Set(links.flatMap((l) => l.wires.flatMap((w) => w.ports)));
  const showsPanel = (a: ApplianceOverview) => a.ports.length > 0 && (!airUplink(a) || a.ports.some((p) => lit.has(p.id)));
  const apH = Math.max(180, ...appls.filter((a) => a.kind === "ap").map((a) => 128 + (airUplink(a) ? 30 : 0) + (showsPanel(a) ? 98 : 0)));
  const H = { host: answer.node ? 300 : 190, switch: 230, router: Math.max(200, 128 + (routerPanel ? 98 : 0) + (path.some((n) => n.kind === "router" && n.gw) ? 76 : 0)), ap: apH, vrouter: 296, internet: 150 } as const;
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
    run(x + 22, y + 66, [[i18n.t("infrastructure:path.portsOnPath"), COL.mute], ...on.flatMap((p, i): [string, string][] => [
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
    // a router host (#598): the VM inside its node, or the machine itself
    if (n.box) {
      const { h: r, at, iface, sameNode } = n.box;
      const vm = r.kind === "virtual";
      const on = [iface?.label, iface?.ip].filter(Boolean).join(" · ") || i18n.t("infrastructure:path.noAddress");
      d.rect({ x, y, width: w, height: hh, strokeColor: COL.appl, backgroundColor: vm ? COL.white : COL.applBg, strokeWidth: 2, strokeStyle: vm && !at.node ? "dashed" : "solid" });
      if (vm) {
        if (at.node) d.text({ x: x + 22, y: y + 16, text: at.node.hostname, size: 32, link: `/hosts/${at.node.id}` });
        else d.text({ x: x + 22, y: y + 32, text: i18n.t("infrastructure:scene.nodeUnknown"), size: 20, color: COL.mute });
        if (at.node) d.text({ x: x + 22, y: y + 58, text: sameNode ? i18n.t("infrastructure:path.sameNode") : i18n.t("infrastructure:path.physicalNode"), size: 16, color: COL.mute });
        d.rect({ x: x + 22, y: y + 90, width: w - 44, height: 110, strokeColor: COL.appl, backgroundColor: COL.applBg, strokeWidth: 2 });
        d.text({ x: x + 40, y: y + 102, text: `${r.hostname} · VM`, size: 26, link: `/hosts/${r.id}` });
        d.text({ x: x + 40, y: y + 140, text: on, size: 16, color: COL.mute });
        const nic = nicColors(n.key);
        if (at.via && at.node) run(x + 40, y + 166, [[i18n.t("infrastructure:path.via"), COL.mute], ...at.via.names.flatMap((v, i): [string, string][] => [...(i ? [[" → ", COL.mute] as [string, string]] : []), [v, nic.get(v) ?? COL.mute]])], 14);
      } else {
        d.text({ x: x + 22, y: y + 16, text: r.hostname, size: 32, link: `/hosts/${r.id}` });
        d.text({ x: x + 22, y: y + 62, text: [applianceKindLabel("router"), r.description].filter(Boolean).join(" · "), size: 17, color: COL.mute });
        d.text({ x: x + 22, y: y + 108, text: on, size: 20, color: COL.net });
      }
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
