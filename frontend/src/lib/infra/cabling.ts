import type { ApplianceOverview, HostOverview, OverviewPort, PortPeer } from "@/api/schemas";
import { isCopper, peerLabel } from "@/lib/appliances";
import { COL, Drawing, textW, vlanColor } from "@/lib/infra/draw";
import type { HostCable, InfraModel, SiteModel } from "@/lib/infra/model";
import { resolvePanel } from "@/lib/panelLayout";
import { portName, portTag } from "@/lib/ports";

/**
 * The physical cabling of one site. Every switch or router with a cable —
 * to a host or to another appliance (#198) — is a band: the appliance at its
 * real panel proportions (the SAME `resolvePanel` the appliance page draws
 * with), the hosts of its top-row ports fanned out above, the bottom-row
 * ones below, in port order so a row's cables never cross. A host appears
 * once, with ALL its cables: a second cable on the same side fans in from
 * the same box, any other one runs out to the lane on the right and into
 * its port; a cable between two bands runs through the same lane. An access
 * point sits as a box at the port it is cabled to. VMs have no cable: they
 * are drawn inside the node they are known to run on.
 */
// SLOT / HOSTW / CHIPW are sized per site from its longest names (see sizeFor).
let SLOT = 210, HOSTW = 176, CHIPW = 74, VM_PER_ROW = 2, LOOSEW = 98;
const HEAD = 300, PCOL = 54, GAPW = 30, PW = 44, PH = 32, FAN = 300, STUB = 26, SWH = 150;

type Occupant = { kind: "host"; host: HostOverview; cable: HostCable } | { kind: "appliance"; appliance: ApplianceOverview; port: OverviewPort };
interface PortGeo { x: number; y: number; up: boolean }
interface Band { a: ApplianceOverview; x: number; y: number; width: number; ports: Map<string, PortGeo>; spans: { above: [number, number, number]; below: [number, number, number] } }

/** Box widths that fit every name of the site: hosts, appliances, VM chips. */
function sizeFor(s: SiteModel) {
  const vms = [...s.vmsByNode.values()].flat();
  CHIPW = Math.max(74, ...vms.map((v) => textW(v.hostname, 11) + 14));
  const sub = (c: HostCable) => `${c.port.role === "mgmt" && !c.port.label ? "MGMT" : portTag(c.port, "p")} · ${c.ifName}${c.vlan != null ? ` · VLAN ${c.vlan}` : ""}`;
  // capped so one absurd name can't blow the whole band up, but high enough
  // for a long all-caps name: names are never cut
  HOSTW = Math.min(
    720,
    Math.max(
      176,
      ...s.hosts.map((h) => textW(h.hostname, 20) + 36),
      ...s.appliances.map((a) => Math.max(textW(a.name, 26), textW(a.model ?? "", 15)) + 34),
      ...s.hostCables.map((c) => textW(sub(c), 13) + 30),
      vms.length ? Math.min(2 * CHIPW + 34, 720) : 0
    )
  );
  VM_PER_ROW = 2 * CHIPW + 34 <= HOSTW ? 2 : 1;
  CHIPW = Math.min(CHIPW, HOSTW - 28);
  SLOT = HOSTW + 34;
  LOOSEW = Math.max(98, ...s.hosts.map((h) => textW(h.hostname, 12) + 14));
}

export function drawCablingSite(d: Drawing, m: InfraModel, s: SiteModel): string {
  sizeFor(s);
  const cablesOf = new Map<string, HostCable[]>(); // appliance id → cables
  for (const c of s.hostCables) cablesOf.set(c.appliance.id, [...(cablesOf.get(c.appliance.id) ?? []), c]);
  // A switch or router with any cable is a band, the ones with hosts first;
  // drawing one only for its hosts left a chain of switches as boxes whose
  // own cables were never followed (#198).
  const linked = new Set(s.links.flatMap((l) => [l.a.id, l.b.id]));
  const hostCount = (a: ApplianceOverview) => cablesOf.get(a.id)?.length ?? 0;
  const bands = s.appliances
    .filter((a) => cablesOf.has(a.id) || (a.kind !== "ap" && linked.has(a.id)))
    .sort((x, y) => hostCount(y) - hostCount(x) || x.name.localeCompare(y.name));
  const bandIds = new Set(bands.map((a) => a.id));

  const vmCount = (h: HostOverview) => s.vmsByNode.get(h.id)?.length ?? 0;
  const occH = (o: Occupant) => (o.kind === "appliance" ? 120 : vmCount(o.host) ? 70 + Math.ceil(vmCount(o.host) / VM_PER_ROW) * 24 + 8 : 70);

  // ---- who sits at which port (first come: a host / an appliance once) -----
  const placedHost = new Map<string, { band: string; port: string }>();
  const placedAppl = new Map<string, { band: string; port: string }>();
  const extras: { cable: HostCable }[] = [];
  const occ = new Map<string, Map<string, Occupant>>(); // band → port id → occupant
  for (const a of bands) {
    const here = new Map<string, Occupant>();
    for (const c of cablesOf.get(a.id) ?? []) {
      if (placedHost.has(c.host.id)) extras.push({ cable: c });
      else {
        placedHost.set(c.host.id, { band: a.id, port: c.port.id });
        here.set(c.port.id, { kind: "host", host: c.host, cable: c });
      }
    }
    for (const l of s.links) {
      const [mine, other, otherPort] = l.a.id === a.id ? [l.aPort, l.b, l.bPort] : l.b.id === a.id ? [l.bPort, l.a, l.aPort] : [null, null, null];
      if (!mine || !other || !otherPort || bandIds.has(other.id) || placedAppl.has(other.id) || other.site_id !== s.site.id) continue;
      placedAppl.set(other.id, { band: a.id, port: mine.id });
      here.set(mine.id, { kind: "appliance", appliance: other, port: otherPort });
    }
    occ.set(a.id, here);
  }

  // ---- geometry of each band ---------------------------------------------
  const geo = bands.map((a) => {
    const panel = resolvePanel(a.ports, a.panel_layout);
    const xs: number[] = [];
    // the panel starts past the band's own texts (drawn 18 in), never on them
    const used = `${a.ports.filter((p) => p.peer).length}/${a.ports.length} ports in use`;
    let x = Math.max(HEAD, 18 + Math.max(textW(a.name, 30), textW(a.model ?? a.kind, 17), textW(used, 15), textW("panel as drawn on its page", 13)) + 30);
    panel.tracks.forEach((t) => {
      xs.push(x);
      x += t === "gap" ? GAPW : PCOL;
    });
    const swW = x + 20;
    const side = (up: boolean) => panel.cells.filter((c) => (c.row === 1 || c.span) === up && occ.get(a.id)!.has(c.port.id));
    const tall = (up: boolean) => Math.max(70, ...side(up).map((c) => occH(occ.get(a.id)!.get(c.port.id)!)));
    // Room above / below the band: its fan when it has occupants there; else
    // just enough for the lane's cables to turn in (and, above a router with
    // a WAN port, for the Internet) — a switch with only uplinks is no
    // reason for a screenful of nothing (#198).
    const wan = a.kind === "router" && a.ports.some((p) => p.role === "wan");
    const room = (up: boolean) => (side(up).length ? tall(up) + FAN : up && wan ? 300 : 120);
    const width = Math.max(swW, side(true).length * SLOT, side(false).length * SLOT);
    return { a, panel, xs, swW, side, tall, room, width };
  });
  const half = Math.max(0, ...geo.map((g) => g.width / 2));
  const cx = half;
  let y = 0;
  const bandOf = new Map<string, Band>();
  const at = new Map<string, { x: number; y: number; h: number; up: boolean }>(); // host / appliance id → box
  for (const g of geo) {
    const swY = y + g.room(true);
    const x0 = cx - g.swW / 2;
    // the appliance, its ports as its panel draws them
    d.rect({ x: x0, y: swY, width: g.swW, height: SWH, strokeColor: COL.appl, backgroundColor: COL.applBg, strokeWidth: 2 });
    d.text({ x: x0 + 18, y: swY + 14, text: g.a.name, size: 30, link: `/appliances/${g.a.id}` });
    d.text({ x: x0 + 18, y: swY + 54, text: g.a.model ?? g.a.kind, size: 17, color: COL.mute });
    d.text({ x: x0 + 18, y: swY + 96, text: `${g.a.ports.filter((p) => p.peer).length}/${g.a.ports.length} ports in use`, size: 15, color: COL.appl });
    d.text({ x: x0 + 18, y: swY + 118, text: "panel as drawn on its page", size: 13, color: COL.mute });
    const ports = new Map<string, PortGeo>();
    for (const c of g.panel.cells) {
      const p = c.port, busy = !!p.peer;
      const px = x0 + g.xs[c.col - 1] + (PCOL - PW) / 2, py = c.span ? swY + 59 : swY + (c.row === 1 ? 34 : 84);
      d.rect({ x: px, y: py, width: PW, height: PH, strokeColor: busy ? COL.ink : COL.mute, backgroundColor: busy ? (p.peer?.kind === "appliance" ? COL.appl : "#86efac") : COL.white, roundness: isCopper(p) ? { type: 3 } : null });
      const lbl = p.role === "mgmt" ? "MGMT" : String(p.number);
      d.text({ x: px + (lbl.length === 1 ? 17 : lbl.length === 2 ? 11 : lbl.length === 3 ? 7 : 4), y: py + 8, text: lbl, size: lbl.length > 3 ? 11 : 13 });
      ports.set(p.id, { x: px + PW / 2, y: c.row === 1 || c.span ? py : py + PH, up: c.row === 1 || !!c.span });
    }
    // the occupants, fanned out in port order
    const spans = { above: [0, 0, 0] as [number, number, number], below: [0, 0, 0] as [number, number, number] };
    for (const up of [true, false]) {
      const list = g.side(up).sort((p, q) => ports.get(p.port.id)!.x - ports.get(q.port.id)!.x);
      const sx = cx - (list.length * SLOT) / 2;
      spans[up ? "above" : "below"] = [sx, sx + list.length * SLOT, g.tall(up)];
      list.forEach((c, i) => {
        const o = occ.get(g.a.id)!.get(c.port.id)!;
        const h = occH(o), bx = sx + i * SLOT + (SLOT - HOSTW) / 2, by = up ? swY - FAN - h : swY + SWH + FAN;
        if (o.kind === "host") hostBox(d, s, bx, by, o.host, o.cable);
        else applBox(d, bx, by, o.appliance, o.port);
        at.set(o.kind === "host" ? o.host.id : o.appliance.id, { x: bx, y: by, h, up });
        const pg = ports.get(c.port.id)!, edge = up ? by + h : by, dir = up ? -1 : 1, hc = bx + HOSTW / 2;
        const color = o.kind === "host" ? cableColor(o.cable) : COL.ink;
        d.line([[pg.x, pg.y], [pg.x, pg.y + dir * STUB], [hc, edge - dir * STUB], [hc, edge]], { strokeColor: color, strokeWidth: o.kind === "host" ? 2 : 3 });
        if (o.kind === "appliance") d.text({ x: hc + 10, y: up ? edge + 12 : edge - 34, text: `${portTag(c.port)} ⇄ ${portTag(o.port)}`, size: 15, color: COL.mute });
      });
    }
    bandOf.set(g.a.id, { a: g.a, x: x0, y: swY, width: g.swW, ports, spans });
    y = swY + SWH + g.room(false) + 260;
  }

  // ---- everything that is not a straight fan: the lane on the right ---------
  const laneBase = cx + half + 160;
  let k = 0;
  const viaLane = (from: [number, number], fromDir: number, to: PortGeo, toBand: Band, color: string, width: number, label?: string) => {
    const lx = laneBase + k * 28, ty = to.up ? toBand.y - 40 - (k % 6) * 10 : toBand.y + SWH + 40 + (k % 6) * 10;
    const fy = from[1] + fromDir * (STUB + (k % 6) * 8);
    d.line([from, [from[0], fy], [lx, fy], [lx, ty], [to.x, ty], [to.x, to.y]], { strokeColor: color, strokeWidth: width });
    if (label) d.text({ x: lx + 12, y: (fy + ty) / 2, text: label, size: 15, color });
    k += 1;
  };
  for (const { cable } of extras) {
    const box = at.get(cable.host.id), band = bandOf.get(cable.appliance.id);
    const to = band?.ports.get(cable.port.id);
    if (!box || !band || !to) continue;
    const color = cableColor(cable), hc = box.x + HOSTW / 2 + 36;
    const sameSide = placedHost.get(cable.host.id)!.band === cable.appliance.id && to.up === box.up;
    if (sameSide) {
      const edge = box.up ? box.y + box.h : box.y, dir = box.up ? -1 : 1;
      d.line([[to.x, to.y], [to.x, to.y + dir * STUB], [hc, edge - dir * STUB], [hc, edge]], { strokeColor: color, strokeWidth: 2 });
    } else {
      viaLane([hc, box.up ? box.y : box.y + box.h], box.up ? -1 : 1, to, band, color, 2, `${cable.host.hostname} ${cable.ifName} → ${cable.appliance.name} ${portTag(cable.port)}`);
    }
  }
  for (const l of s.links) {
    const A = bandOf.get(l.a.id), B = bandOf.get(l.b.id);
    const lag = !!(l.aPort.bond_id && l.bPort.bond_id);
    const color = lag ? COL.lag : COL.ink, w = lag ? 4 : 3;
    if (A && B) {
      const pa = A.ports.get(l.aPort.id)!, pb = B.ports.get(l.bPort.id)!;
      viaLane([pa.x, pa.y], pa.up ? -1 : 1, pb, B, color, w, `${l.a.name} ${portTag(l.aPort)} ⇄ ${portTag(l.bPort)} ${l.b.name}`);
      continue;
    }
    // a placed appliance (router, AP) cabled to a second band
    for (const [appl, band, bp, ap] of [[l.a, B, l.bPort, l.aPort], [l.b, A, l.aPort, l.bPort]] as const) {
      const box = at.get(appl.id), placed = placedAppl.get(appl.id);
      if (!box || !band || !placed || placed.band === band.a.id) continue;
      const to = band.ports.get(bp.id)!;
      viaLane([box.x + HOSTW / 2 + 36, box.up ? box.y : box.y + box.h], box.up ? -1 : 1, to, band, color, w, `${appl.name} ${portTag(ap)} ⇄ ${portTag(bp)}`);
    }
  }
  // Internet above every router with a WAN port, wherever it was drawn
  for (const a of s.appliances.filter((x) => x.kind === "router" && x.ports.some((p) => p.role === "wan"))) {
    const box = at.get(a.id) ?? (bandOf.get(a.id) ? { x: bandOf.get(a.id)!.x + 40, y: bandOf.get(a.id)!.y, h: SWH, up: true } : null);
    if (!box) continue;
    const wan = a.ports.find((p) => p.role === "wan")!;
    const cxb = box.x + HOSTW / 2, top = box.up ? box.y : box.y + box.h;
    if (box.up) {
      d.cloud(cxb, top - 230);
      d.line([[cxb, top - 126], [cxb, top]], { strokeStyle: "dashed", strokeColor: COL.mute, strokeWidth: 1 });
    } else {
      d.cloud(cxb, top + 110);
      d.line([[cxb, top], [cxb, top + 110]], { strokeStyle: "dashed", strokeColor: COL.mute, strokeWidth: 1 });
    }
    d.text({ x: cxb + 12, y: box.up ? top - 80 : top + 40, text: portTag(wan, "WAN "), size: 15, color: COL.mute });
  }

  // ---- what has no place on a band ---------------------------------------
  const loose = (title: string, hosts: HostOverview[]) => {
    if (!hosts.length) return;
    const WC = Math.max(3, Math.floor(1100 / (LOOSEW + 6)));
    d.rect({ x: 0, y, width: WC * (LOOSEW + 6) + 40, height: Math.ceil(hosts.length / WC) * 40 + 90, strokeColor: COL.mute, backgroundColor: "transparent", strokeStyle: "dashed" });
    d.text({ x: 20, y: y + 16, text: `${title} · ${hosts.length}`, size: 20, color: COL.mute });
    hosts.forEach((h, i) => {
      const hx = 20 + (i % WC) * (LOOSEW + 6), hy = y + 60 + Math.floor(i / WC) * 40;
      const vc = vlanColor(firstVlan(h));
      d.rect({ x: hx, y: hy, width: LOOSEW, height: 32, strokeColor: vc, backgroundColor: h.kind === "virtual" ? COL.vmBg : COL.white });
      d.text({ x: hx + 6, y: hy + 8, text: h.hostname, size: 12, link: `/hosts/${h.id}` });
    });
    y += Math.ceil(hosts.length / WC) * 40 + 160;
  };
  const vmsOnShownNodes = new Set([...s.vmsByNode.entries()].filter(([node]) => at.has(node)).flatMap(([, vms]) => vms.map((v) => v.id)));
  loose("no cable recorded", s.hosts.filter((h) => h.kind === "physical" && !placedHost.has(h.id)));
  loose("VMs whose node is not drawn here", s.hosts.filter((h) => h.kind === "virtual" && !vmsOnShownNodes.has(h.id)));
  const lonely = s.appliances.filter((a) => !bandIds.has(a.id) && !placedAppl.has(a.id));
  // Left over: really uncabled, or (an AP on an AP) cabled to no band.
  lonely.forEach((a, i) => applBox(d, i * 220, y, a, null, a.ports.find((p) => p.peer)?.peer ?? null));

  const cables = s.hostCables.length;
  const multi = [...new Set(s.hostCables.map((c) => c.host.id))].filter((id) => s.hostCables.filter((c) => c.host.id === id).length > 1).length;
  return `${s.appliances.length} appliances · ${s.hosts.length} hosts — ${placedHost.size} cabled with ${cables} cables${multi ? ` (${multi} with more than one)` : ""}`;
}

const firstVlan = (h: HostOverview) => h.interfaces.find((i) => i.network)?.network?.vlan ?? null;
const cableColor = (c: HostCable) => vlanColor(c.vlan);

function hostBox(d: Drawing, s: SiteModel, x: number, y: number, h: HostOverview, c: HostCable) {
  const vms = s.vmsByNode.get(h.id) ?? [];
  const vc = vlanColor(c.vlan ?? firstVlan(h));
  const height = vms.length ? 70 + Math.ceil(vms.length / VM_PER_ROW) * 24 + 8 : 70;
  d.rect({ x, y, width: HOSTW, height, strokeColor: vc, backgroundColor: COL.white, strokeWidth: 2 });
  d.rect({ x, y, width: 10, height, strokeColor: vc, backgroundColor: vc, roundness: null });
  d.text({ x: x + 18, y: y + 10, text: h.hostname, size: 20, link: `/hosts/${h.id}` });
  d.text({ x: x + 18, y: y + 40, text: `${c.port.role === "mgmt" && !c.port.label ? "MGMT" : portTag(c.port, "p")} · ${c.ifName}${c.vlan != null ? ` · VLAN ${c.vlan}` : ""}`, size: 13, color: COL.mute });
  vms.forEach((v, k) => {
    const vx = x + 14 + (k % VM_PER_ROW) * (CHIPW + 6), vy = y + 70 + Math.floor(k / VM_PER_ROW) * 24;
    d.rect({ x: vx, y: vy, width: CHIPW, height: 20, strokeColor: vlanColor(firstVlan(v)), backgroundColor: COL.vmBg });
    d.text({ x: vx + 5, y: vy + 3, text: v.hostname, size: 11, link: `/hosts/${v.id}` });
  });
}

function applBox(d: Drawing, x: number, y: number, a: ApplianceOverview, port: OverviewPort | null, far: PortPeer | null = null) {
  d.rect({ x, y, width: HOSTW, height: 120, strokeColor: COL.appl, backgroundColor: COL.applBg, strokeWidth: 2 });
  d.text({ x: x + 16, y: y + 14, text: a.name, size: 26, link: `/appliances/${a.id}` });
  d.text({ x: x + 16, y: y + 50, text: a.model ?? a.kind, size: 15, color: COL.mute });
  const where = port ? portName(port, a.kind, { lower: true }) : far ? `→ ${peerLabel(far)}` : "not cabled";
  d.text({ x: x + 16, y: y + 78, text: where, size: 14, color: COL.appl });
}
