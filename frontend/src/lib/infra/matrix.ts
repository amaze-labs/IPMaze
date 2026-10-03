import type { ApplianceOverview, HostOverview } from "@/api/schemas";
import { currentNodeId } from "@/lib/hostTree";
import { COL, Drawing, textW, vlanColor, type El } from "@/lib/infra/draw";
import type { InfraModel, SiteModel } from "@/lib/infra/model";
import { portTag } from "@/lib/ports";

/**
 * Switch × VLAN matrix of one site. Columns are the appliances hosts are
 * cabled to (plus "no cable recorded"), rows are the site's networks, a cell
 * holds the hosts that have an interface on that network AND reach it
 * through that appliance: the interface's own cable, a bond member's cable
 * for the bond's device row, or — for a VM — the cable of the node it is
 * known to run on. A VLAN spanning three switches is one row, three cells.
 */
// HW / COLW are sized per site from its longest host and appliance names.
let HW = 84, COLW = 6 * (84 + 8) + 40, ROWHEAD = 440;
const HH = 34, GAP = 8, PER = 6, CG = 170;
const NONE = "__none__";

export function drawMatrixSite(d: Drawing, m: InfraModel, s: SiteModel): string {
  HW = Math.min(240, Math.max(84, ...s.hosts.map((h) => textW(h.hostname, 12) + 14)));
  COLW = Math.max(PER * (HW + GAP) + 40, ...s.appliances.map((a) => Math.max(textW(`▦  ${a.name}`, 32), textW(a.model ?? "", 18)) + 80));
  ROWHEAD = Math.max(440, ...s.networks.map((n) => Math.max(textW(n.subnet, 34), textW(`${n.description ?? "Network"} · VLAN ${n.vlan ?? ""}`, 22)) + 60));
  // ---- which appliance each (host, network) goes through ----------------
  const hostById = m.hostById;
  const ifaceAppliance = (h: HostOverview, ifaceId: string): string | null => {
    const i = h.interfaces.find((x) => x.id === ifaceId);
    if (!i) return null;
    if (i.cabled_to?.kind === "appliance" && i.cabled_to.appliance_id) return i.cabled_to.appliance_id;
    if (i.represents_bond_id) {
      const member = h.interfaces.find((x) => x.bond_id === i.represents_bond_id && x.cabled_to?.kind === "appliance");
      if (member?.cabled_to?.appliance_id) return member.cabled_to.appliance_id;
    }
    return null;
  };
  const anyAppliance = (h: HostOverview) => h.interfaces.find((i) => i.cabled_to?.kind === "appliance")?.cabled_to?.appliance_id ?? null;

  const cell = new Map<string, Map<string, HostOverview[]>>(); // network → column → hosts
  const put = (net: string, col: string, h: HostOverview) => {
    const row = cell.get(net) ?? new Map<string, HostOverview[]>();
    cell.set(net, row);
    const list = row.get(col) ?? [];
    if (!list.some((x) => x.id === h.id)) list.push(h);
    row.set(col, list);
  };
  const siteNets = new Set(s.networks.map((n) => n.id));
  for (const h of s.hosts) {
    const node = h.kind === "virtual" ? currentNodeId(h) : null;
    const nodeHost = node ? hostById.get(node) : undefined;
    for (const i of h.interfaces) {
      if (!i.network || !siteNets.has(i.network.id)) continue;
      const col = ifaceAppliance(h, i.id) ?? (nodeHost ? anyAppliance(nodeHost) : null) ?? NONE;
      put(i.network.id, col, h);
    }
  }
  const used = new Set([...cell.values()].flatMap((r) => [...r.keys()]));
  const columns: (ApplianceOverview | null)[] = [...s.appliances.filter((a) => used.has(a.id)), ...(used.has(NONE) ? [null] : [])];
  const others = s.appliances.filter((a) => !used.has(a.id));
  if (columns.length === 0 && others.length === 0 && s.networks.length === 0) return "nothing recorded";

  // ---- appliance boxes: columns on one row, the others above them ----------
  const colX = (i: number) => ROWHEAD + 40 + i * (COLW + CG);
  const rowY = 300, upY = 0, top = 600;
  const boxOf = new Map<string, El>();
  const box = (a: ApplianceOverview, x: number, y: number, sub: string) => {
    const r = d.rect({ x, y, width: COLW - 40, height: 150, strokeColor: COL.appl, backgroundColor: COL.applBg, strokeWidth: 2 });
    d.text({ x: x + 18, y: y + 14, text: `${a.kind === "router" ? "⇄" : a.kind === "ap" ? "◠" : "▦"}  ${a.name}`, size: 32, link: `/appliances/${a.id}` });
    d.text({ x: x + 18, y: y + 58, text: a.model ?? a.kind, size: 18, color: COL.mute });
    d.text({ x: x + 18, y: y + 86, text: `${a.ports.filter((p) => p.peer).length}/${a.ports.length} ports in use`, size: 16, color: COL.appl });
    d.text({ x: x + 18, y: y + 112, text: sub, size: 16 });
    boxOf.set(a.id, r);
    return r;
  };
  const colHosts = (id: string) => new Set([...cell.values()].flatMap((r) => (r.get(id) ?? []).map((h) => h.id))).size;
  const colVlans = (id: string) => s.networks.filter((n) => cell.get(n.id)?.has(id)).map((n) => n.vlan ?? "–");
  columns.forEach((a, i) => {
    if (a) box(a, colX(i) + 20, rowY, `${colHosts(a.id)} hosts · VLAN ${colVlans(a.id).join(", ")}`);
    else {
      d.rect({ x: colX(i) + 20, y: rowY, width: COLW - 40, height: 150, strokeColor: COL.mute, backgroundColor: "transparent", strokeStyle: "dashed" });
      d.text({ x: colX(i) + 38, y: rowY + 20, text: "no cable recorded", size: 28, color: COL.mute });
      d.text({ x: colX(i) + 38, y: rowY + 66, text: `${colHosts(NONE)} hosts · not plugged anywhere we know`, size: 16, color: COL.mute });
    }
  });
  // the others (routers, APs with no host cable) above the column they link to
  const linkedTo = (a: ApplianceOverview) => s.links.map((l) => (l.a.id === a.id ? l.b.id : l.b.id === a.id ? l.a.id : null)).find((x) => x && boxOf.has(x)) ?? null;
  let spare = 0;
  for (const a of others) {
    const near = linkedTo(a);
    const ci = near ? columns.findIndex((c) => c?.id === near) : -1;
    const x = ci >= 0 && ![...boxOf.values()].some((b) => b.y === upY && Math.abs(b.x - (colX(ci) + 20)) < 10) ? colX(ci) + 20 : colX(columns.length + spare++) + 20;
    box(a, x, upY, a.kind === "router" ? "router" : a.kind === "ap" ? "access point" : "no host cabled");
  }
  // Internet above every router with a WAN port
  for (const a of s.appliances.filter((x) => x.kind === "router" && x.ports.some((p) => p.role === "wan"))) {
    const b = boxOf.get(a.id)!;
    const cx = b.x + b.width / 2;
    d.cloud(cx, b.y - 240);
    d.line([[cx, b.y - 136], [cx, b.y]], { strokeStyle: "dashed", strokeColor: COL.mute, strokeWidth: 1 });
    const wan = a.ports.find((p) => p.role === "wan")!;
    d.text({ x: cx + 12, y: b.y - 90, text: portTag(wan, "WAN "), size: 15, color: COL.mute });
  }
  // cables between appliances
  s.links.forEach((l, k) => {
    const A = boxOf.get(l.a.id), B = boxOf.get(l.b.id);
    if (!A || !B) return;
    const lbl = `${portTag(l.aPort)} ⇄ ${portTag(l.bPort)}`;
    const lag = !!(l.aPort.bond_id && l.bPort.bond_id);
    const style = lag ? { strokeColor: COL.lag, strokeWidth: 4 } : { strokeWidth: 2 };
    if (A.y === B.y) {
      const [L, R] = A.x < B.x ? [A, B] : [B, A];
      const adjacent = R.x - (L.x + L.width) < CG + 10;
      const y = L.y + L.height / 2 + (k % 3) * 14 - 14;
      if (adjacent) d.line([[L.x + L.width, y], [R.x, y]], style);
      else {
        const hy = L.y - 40 - (k % 4) * 18;
        d.line([[L.x + L.width / 2 + 40, L.y], [L.x + L.width / 2 + 40, hy], [R.x + R.width / 2 - 40, hy], [R.x + R.width / 2 - 40, R.y]], style);
      }
      d.label((L.x + L.width + R.x) / 2, y - 40, lbl, { color: lag ? COL.lag : COL.mute });
    } else {
      const [U, D] = A.y < B.y ? [A, B] : [B, A];
      const x1 = U.x + U.width / 2, x2 = D.x + D.width / 2;
      d.line([[x1, U.y + U.height], [x1, (U.y + U.height + D.y) / 2], [x2, (U.y + U.height + D.y) / 2], [x2, D.y]], style);
      d.text({ x: x2 + 12, y: (U.y + U.height + D.y) / 2 + 8, text: lbl, size: 15, color: lag ? COL.lag : COL.mute });
    }
  });

  // ---- the matrix -------------------------------------------------------------
  let y = top;
  columns.forEach((_, i) => d.line([[colX(i) + COLW / 2, rowY + 150], [colX(i) + COLW / 2, top - 8]], { strokeWidth: 3 }));
  d.text({ x: 0, y: top - 56, text: "network ↓  ·  switch →", size: 20, color: COL.mute });
  for (const n of s.networks) {
    const row = cell.get(n.id) ?? new Map<string, HostOverview[]>();
    const vc = vlanColor(n.vlan);
    const counts = columns.map((c) => row.get(c?.id ?? NONE)?.length ?? 0);
    const h = Math.max(150, Math.max(0, ...counts.map((c) => Math.ceil(c / PER))) * (HH + GAP) + 70);
    const total = new Set([...row.values()].flat().map((x) => x.id)).size, spans = counts.filter(Boolean).length;
    d.rect({ x: 0, y, width: ROWHEAD, height: h, strokeColor: COL.hair, backgroundColor: COL.paper });
    d.rect({ x: 0, y, width: 14, height: h, strokeColor: vc, backgroundColor: vc, roundness: null });
    d.text({ x: 34, y: y + 18, text: n.subnet, size: 34, color: COL.net, link: `/networks/${n.id}` });
    d.text({ x: 34, y: y + 64, text: `${n.description ?? "Network"}${n.vlan != null ? ` · VLAN ${n.vlan}` : ""}`, size: 22 });
    d.text({ x: 34, y: y + 96, text: `${total} hosts${spans ? ` · on ${spans} ${spans === 1 ? "column" : "columns"}` : ""}`, size: 18, color: spans > 1 ? vc : COL.mute });
    if (columns.length > 1) d.rect({ x: ROWHEAD + 20, y: y + h / 2 - 2, width: colX(columns.length) - ROWHEAD - 40, height: 4, strokeColor: vc, backgroundColor: vc, opacity: 35, roundness: null, strokeWidth: 0.5 });
    columns.forEach((c, i) => {
      const list = row.get(c?.id ?? NONE) ?? [], x = colX(i);
      if (!list.length) {
        d.rect({ x: x + 20, y: y + 10, width: COLW - 40, height: h - 20, strokeColor: COL.hair, backgroundColor: "transparent", strokeStyle: "dashed", opacity: 60 });
        d.label(x + COLW / 2, y + h / 2 - 12, "not here", { size: 15 });
        return;
      }
      d.rect({ x: x + 20, y: y + 10, width: COLW - 40, height: h - 20, strokeColor: vc, backgroundColor: COL.white, strokeWidth: 2 });
      d.text({ x: x + 34, y: y + 20, text: `${list.length} ${list.length === 1 ? "host" : "hosts"}`, size: 18, color: vc });
      list.forEach((hst, k) => {
        const phys = hst.kind === "physical";
        const hx = x + 30 + (k % PER) * (HW + GAP), hy = y + 52 + Math.floor(k / PER) * (HH + GAP);
        d.rect({ x: hx, y: hy, width: HW, height: HH, strokeColor: phys ? COL.phys : COL.vm, backgroundColor: phys ? COL.physBg : COL.vmBg });
        d.text({ x: hx + 6, y: hy + 9, text: hst.hostname, size: 12, link: `/hosts/${hst.id}` });
      });
    });
    y += h + 24;
  }
  const hosts = s.hosts.length;
  return `${s.appliances.length} ${s.appliances.length === 1 ? "appliance" : "appliances"} · ${s.networks.length} networks · ${hosts} hosts`;
}

export function matrixLegend(d: Drawing, x: number, y: number) {
  [["appliance", COL.appl, COL.applBg], ["physical host", COL.phys, COL.physBg], ["virtual machine (on its node's switch)", COL.vm, COL.vmBg]].forEach(([l, s, b], k) => {
    d.rect({ x: x + k * 440, y, width: 30, height: 24, strokeColor: s, backgroundColor: b });
    d.text({ x: x + 44 + k * 440, y, text: l, size: 20 });
  });
}
