import type { ApplianceOverview, HostOverview, OverviewPort } from "@/api/schemas";
import { currentNodeId } from "@/lib/hostTree";
import { cableColor, COL, Drawing, textW, vlanColor } from "@/lib/infra/draw";
import type { InfraModel, SiteModel } from "@/lib/infra/model";
import { resolvePanel } from "@/lib/panelLayout";
import { portTag } from "@/lib/ports";

/**
 * The path of ONE host to the Internet: the host (inside the node it runs on
 * when it is a VM), its cables, then — along the recorded appliance links —
 * the shortest way from each appliance it is cabled to up to a router, and
 * the router's WAN. Every hop is a real record; when one is missing the path
 * stops there and says so.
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
interface Edge { from: string; to: string; ports: [OverviewPort, OverviewPort][] }

export function hostPath(m: InfraModel, s: SiteModel, h: HostOverview) {
  const nodeId = h.kind === "virtual" ? currentNodeId(h) : null;
  const node = nodeId ? m.hostById.get(nodeId) ?? null : null;
  const start = node ?? h;
  const cables = s.hostCables.filter((c) => c.host.id === start.id);
  // appliance graph of the site (a LAG is several links between one pair)
  const adj = new Map<string, { to: ApplianceOverview; mine: OverviewPort; theirs: OverviewPort }[]>();
  for (const l of s.links) {
    adj.set(l.a.id, [...(adj.get(l.a.id) ?? []), { to: l.b, mine: l.aPort, theirs: l.bPort }]);
    adj.set(l.b.id, [...(adj.get(l.b.id) ?? []), { to: l.a, mine: l.bPort, theirs: l.aPort }]);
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
  const firsts = [...new Map(cables.map((c) => [c.appliance.id, c.appliance])).values()];
  const chains = firsts.map(toRouter);
  const col = new Map<string, number>();
  for (const ch of chains) ch.forEach((a, i) => col.set(a.id, Math.max(col.get(a.id) ?? 0, i + 1)));
  const hops: Hop[] = [...col.entries()].map(([id, c]) => ({ a: m.applianceById.get(id)!, col: c }));
  const edges: Edge[] = [];
  const edge = (from: string, to: string, p: [OverviewPort, OverviewPort]) => {
    const e = edges.find((x) => x.from === from && x.to === to);
    if (e) { if (!e.ports.some(([q]) => q.id === p[0].id)) e.ports.push(p); }
    else edges.push({ from, to, ports: [p] });
  };
  for (const ch of chains) for (let i = 0; i + 1 < ch.length; i++) {
    for (const n of adj.get(ch[i].id) ?? []) if (n.to.id === ch[i + 1].id) edge(ch[i].id, ch[i + 1].id, [n.mine, n.theirs]);
  }
  const router = hops.filter((x) => x.a.kind === "router").sort((p, q) => q.col - p.col)[0]?.a ?? null;

  // where independent paths first meet: the first appliance of the first
  // chain that every chain reaches
  const meet = chains.length > 1 ? chains[0].find((a) => chains.every((c) => c.some((x) => x.id === a.id))) ?? null : null;
  // the answer line
  const iface = h.interfaces.find((i) => i.ip) ?? h.interfaces.find((i) => i.network);
  const net = iface?.network ? m.networkById.get(iface.network.id) : undefined;
  const answer: PathAnswer = {
    host: h,
    node,
    ip: iface?.ip ? `${iface.ip}/${net?.subnet.split("/")[1] ?? ""}` : iface?.addressing === "dhcp" ? `DHCP · ${net?.subnet ?? ""}` : "no address",
    vlan: iface?.network?.vlan ?? null,
    gateway: net?.gateway ?? null,
    hops: cables.length ? Math.max(0, ...hops.map((x) => x.col)) + (router?.ports.some((p) => p.role === "wan") ? 1 : 0) : null,
    note: !cables.length
      ? h.kind === "virtual" && !node
        ? "Its current node is unknown, so there is no cable to follow."
        : "No cable recorded for it, so there is no path to draw."
      : firsts.length > 1
        ? `${firsts.length} independent paths${meet ? `, they meet at ${meet.name}` : ""}.`
        : `${cables.length} ${cables.length === 1 ? "link" : "links"} from ${node ? "its node" : "it"}${cables.length > 1 ? " (a bond)" : ""}${router ? "" : " · no router recorded beyond it"}.`,
  };
  return { answer, start, cables, hops, edges, router };
}

export function drawPath(d: Drawing, m: InfraModel, s: SiteModel, h: HostOverview, vertical: boolean) {
  const { answer, start, cables, hops, edges, router } = hostPath(m, s, h);
  // node widths fit their longest name
  const applW = Math.max(0, ...hops.map((x) => Math.max(textW(x.a.name, 34), textW(x.a.model ?? "", 17)) + 50));
  const W = {
    host: Math.max(380, textW(h.hostname, answer.node ? 26 : 32) + 80, answer.node ? textW(answer.node.hostname, 32) + 50 : 0, textW(answer.ip, 22) + 50),
    switch: Math.max(540, applW),
    router: Math.max(400, applW, answer.gateway ? textW(`gateway ${answer.gateway} · VLAN ${answer.vlan ?? ""}`, 17) + 80 : 0),
    ap: Math.max(360, applW),
    internet: 300,
  };
  // a router draws its panel (when it has ports) and its gateway under it
  const routerPanel = hops.some((x) => x.a.kind === "router" && x.a.ports.length > 0);
  const H = { host: answer.node ? 300 : 190, switch: 230, router: Math.max(200, 128 + (routerPanel ? 98 : 0) + (answer.gateway ? 76 : 0)), ap: 180, internet: 150 } as const;
  const STEP = 300;
  const kindOf = (a: ApplianceOverview) => (a.kind === "switch" ? "switch" : a.kind === "router" ? "router" : "ap");
  type Node = { key: string; kind: keyof typeof W; col: number; row: number };
  const nodes: Node[] = [{ key: "host", kind: "host", col: 0, row: 0 }];
  const maxCol = Math.max(0, ...hops.map((x) => x.col));
  for (let c = 1; c <= maxCol; c++) hops.filter((x) => x.col === c).forEach((x, i) => nodes.push({ key: x.a.id, kind: kindOf(x.a), col: c, row: i }));
  const wan = router?.ports.find((p) => p.role === "wan");
  if (router && wan) nodes.push({ key: "net", kind: "internet", col: maxCol + 1, row: 0 });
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
  /** Texts side by side on one line, each in its own colour. Advanced by
   *  `textW` minus what it overcounts on spaces and commas (~0.3 em, not
   *  0.6), or the pieces drift apart. */
  const run = (x: number, y: number, parts: [string, string][], size: number) => {
    for (const [text, color] of parts) {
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
    panel.tracks.forEach((t) => { xs.push(cx); cx += t === "gap" ? 9 : t === "cage" ? 18 : 16; });
    d.rect({ x: x + 22, y, width: Math.min(w - 44, cx - x - 14), height: 44, strokeColor: "#a1a1aa", backgroundColor: "#f4f4f5" });
    for (const c of panel.cells) {
      const isWan = c.port.id === wan?.id;
      const k = cableCol.get(c.port.id) ?? (isWan ? COL.mute : null);
      d.rect({ x: xs[c.col - 1], y: c.span ? y + 15 : y + 6 + (c.row - 1) * 16, width: 14, height: 12, strokeColor: isWan ? COL.wan : k ?? "#a1a1aa", backgroundColor: k ?? COL.white, strokeWidth: k ? 2 : 1 });
    }
    const on = a.ports.filter((p) => cableCol.has(p.id) || p.id === wan?.id);
    run(x + 22, y + 66, [["ports on this path: ", COL.mute], ...on.flatMap((p, i): [string, string][] => [
      ...(i ? [[", ", COL.mute] as [string, string]] : []),
      [p.role === "mgmt" ? "MGMT" : String(p.number), cableCol.get(p.id) ?? COL.mute],
    ])], 17);
  };

  for (const n of nodes) {
    const { x, y, w, h: hh } = box.get(n.key)!;
    if (n.kind === "internet") {
      d.ellipse({ x, y, width: w, height: hh, strokeColor: COL.mute, backgroundColor: "#f4f4f5", fillStyle: "hachure", strokeStyle: "dashed" });
      d.label(x + w / 2, y + 50, "Internet", { size: 32, color: COL.ink });
      continue;
    }
    if (n.kind === "host") {
      const vc = vlanColor(answer.vlan);
      d.rect({ x, y, width: w, height: hh, strokeColor: vc, backgroundColor: COL.white, strokeWidth: 2 });
      if (answer.node) {
        d.text({ x: x + 22, y: y + 16, text: answer.node.hostname, size: 32, link: `/hosts/${answer.node.id}` });
        d.text({ x: x + 22, y: y + 58, text: "physical · the node it runs on", size: 16, color: COL.mute });
        d.rect({ x: x + 22, y: y + 96, width: w - 44, height: 110, strokeColor: vc, backgroundColor: COL.vmBg, strokeWidth: 2 });
        d.text({ x: x + 40, y: y + 108, text: `${h.hostname} · VM`, size: 26, link: `/hosts/${h.id}` });
        d.text({ x: x + 40, y: y + 146, text: `${answer.ip}${answer.vlan != null ? ` · VLAN ${answer.vlan}` : ""}`, size: 16, color: COL.mute });
        run(x + 22, y + 226, [[`${cables.length} ${cables.length === 1 ? "cable" : "cables"}: ${cables.length ? "" : "none recorded"}`, COL.mute], ...nics(cables.map((c) => c.ifName))], 16);
      } else {
        d.rect({ x, y, width: 12, height: hh, strokeColor: vc, backgroundColor: vc, roundness: null });
        d.text({ x: x + 24, y: y + 16, text: h.hostname, size: 32, link: `/hosts/${h.id}` });
        d.text({ x: x + 24, y: y + 58, text: `${h.kind}${h.description ? ` · ${h.description}` : ""}`, size: 16, color: COL.mute });
        d.text({ x: x + 24, y: y + 96, text: answer.ip, size: 22, color: COL.net });
        d.text({ x: x + 24, y: y + 132, text: answer.vlan != null ? `VLAN ${answer.vlan}` : "no VLAN", size: 18, color: vc });
        run(x + 24, y + 158, [["NICs: ", COL.mute], ...nics(start.interfaces.filter((i) => !i.represents_bond_id).map((i) => i.label))], 14);
      }
      continue;
    }
    const a = m.applianceById.get(n.key)!;
    d.rect({ x, y, width: w, height: hh, strokeColor: COL.appl, backgroundColor: COL.applBg, strokeWidth: 2 });
    d.text({ x: x + 22, y: y + 16, text: a.name, size: 34, link: `/appliances/${a.id}` });
    d.text({ x: x + 22, y: y + 62, text: a.model ?? a.kind, size: 17, color: COL.mute });
    let ry = y + 108;
    if (a.ports.length) { panelAt(a, x, ry, w); ry += 98; }
    if (a.kind === "router" && answer.gateway) {
      d.rect({ x: x + 22, y: ry, width: w - 44, height: 56, strokeColor: COL.net, backgroundColor: "#eef2ff" });
      d.text({ x: x + 36, y: ry + 16, text: `gateway ${answer.gateway}${answer.vlan != null ? ` · VLAN ${answer.vlan}` : ""}`, size: 17, color: COL.net });
    }
  }

  // ---- links ------------------------------------------------------------------
  const colOf = new Map(nodes.map((n) => [n.key, n.col]));
  const lowest = Math.max(...[...box.values()].map((b) => b.y + b.h));
  const rightmost = Math.max(...[...box.values()].map((b) => b.x + b.w));
  let low = 0;
  const join = (from: string, to: string, colors: string[], lines: string[], bottom: string, bundle: boolean, dashed = false) => {
    const A = box.get(from)!, B = box.get(to)!;
    const wires = colors.length;
    const spread = (wires - 1) * 8; // half the bundle's width
    const wire = (k: number, pts: [number, number][]) => d.line(pts, { strokeColor: colors[k], strokeWidth: wires > 1 ? 4 : 3, strokeStyle: dashed ? "dashed" : "solid" });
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
  const byAppliance = new Map<string, typeof cables>();
  for (const c of cables) byAppliance.set(c.appliance.id, [...(byAppliance.get(c.appliance.id) ?? []), c]);
  for (const [aid, cs] of byAppliance) {
    const lag = cs.length > 1;
    join("host", aid, cs.map((c) => cableCol.get(c.port.id)!), cs.map((c) => `${c.ifName} → ${c.port.role === "mgmt" && !c.port.label ? "MGMT" : portTag(c.port)}`), lag ? `bond · ${cs.length} links` : cs[0].vlan != null ? `VLAN ${cs[0].vlan}` : "", lag);
  }
  for (const e of edges) {
    const lag = e.ports.length > 1;
    join(e.from, e.to, e.ports.map(([p]) => cableCol.get(p.id)!), e.ports.map(([p, q]) => `${portTag(p)} ⇄ ${portTag(q)}`), lag ? `LAG · ${e.ports.length} links` : "uplink", lag);
  }
  if (router && wan) join(router.id, "net", [COL.mute], [portTag(wan, "WAN ")], "to the provider", false, true);
  if (!cables.length) {
    const b = box.get("host")!;
    d.text({ x: vertical ? b.x : b.x + b.w + 60, y: vertical ? b.y + b.h + 60 : b.y + b.h / 2 - 20, text: answer.note, size: 24, color: COL.mute });
  }

  // the logo + title, in the corner
  const minX = Math.min(...[...box.values()].map((b) => b.x)), minY = Math.min(...[...box.values()].map((b) => b.y));
  d.image(minX, minY - 184, 90);
  d.text({ x: minX + 110, y: minY - 174, text: `path of ${h.hostname}`, size: 36 });
  d.text({ x: minX + 110, y: minY - 124, text: `${s.site.name} · read-only, from the inventory`, size: 16, color: COL.mute });
  d.sign(minX + 110, minY - 98, 16);
  return answer;
}
