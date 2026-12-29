import type { ApplianceOverview, HostOverview, Network } from "@/api/schemas";
import i18n from "@/i18n";
import { cloudNetworkOf, wayOutOf } from "@/lib/cloud";
import { applianceKindLabel, COL, Drawing, hostKindLabel, textW } from "@/lib/infra/draw";
import type { InfraModel, SiteModel } from "@/lib/infra/model";
import type { PathAnswer } from "@/lib/infra/path";
import { routerClouds } from "@/lib/infra/routing";
import { publicAddressesText } from "@/lib/publicAddresses";
import { uplinkCloud } from "@/lib/uplinks";

/**
 * The path of a machine at a cloud site (#717): the machine, its subnet, the
 * way out recorded for it, the Internet. There is no cable to follow. A
 * router of ours as the way out goes on by its Internet lines, else by the
 * subnet of its own that has a way out. A subnet with no way out, or with none
 * recorded, ends the path there and says which of the two it is.
 */

interface Line { text: string; size: number; color: string; link?: string }
type Step =
  | { kind: "box"; lines: Line[]; stroke: string; bg: string; dashed?: boolean; wire: string }
  | { kind: "internet"; title?: string; sub?: string; wire: string };

const line = (text: string, size = 17, color: string = COL.mute, link?: string): Line => ({ text, size, color, link });

export function drawCloudPath(d: Drawing, m: InfraModel, s: SiteModel, h: HostOverview, vertical: boolean): PathAnswer {
  // the one in a subnet of this site: a mesh is no way to the Internet
  const here = h.interfaces.filter((i) => i.network && s.networks.some((n) => n.id === i.network!.id));
  const inSubnet = here.find((i) => i.ip) ?? here[0];
  const iface = inSubnet ?? h.interfaces.find((i) => i.ip);
  let net: Network | undefined = inSubnet?.network ? m.networkById.get(inSubnet.network.id) : undefined;
  const own = publicAddressesText([...new Set(h.interfaces.flatMap((i) => i.public_addresses ?? []))]);
  const ip = iface?.ip
    ? `${iface.ip}${net ? `/${net.subnet.split("/")[1]}` : ""}`
    : iface?.addressing === "dhcp"
      ? i18n.t("infrastructure:path.dhcpOn", { subnet: net?.subnet ?? "" })
      : i18n.t("infrastructure:path.noAddress");

  const publicLine = (address: string) => line(`${i18n.t("infrastructure:logical.publicAddress")} ${address}`, 17, "#059669");
  const steps: Step[] = [{
    kind: "box",
    stroke: COL.net,
    bg: COL.white,
    wire: "",
    lines: [
      line(h.hostname, 30, COL.ink, `/hosts/${h.id}`),
      line([hostKindLabel(h.kind), h.description].filter(Boolean).join(" · "), 16),
      line(ip, 22, COL.net),
      ...(own ? [publicLine(own)] : []),
    ],
  }];
  const facts: string[] = [];
  const stop = (text: string) => steps.push({ kind: "box", stroke: COL.mute, bg: COL.white, dashed: true, wire: "", lines: [line(text, 22)] });
  const applianceLines = (a: ApplianceOverview): Line[] => {
    const addresses = publicAddressesText([...new Set(a.public_addresses.map((r) => r.address))]);
    return [
      line(a.name, 30, COL.ink, `/appliances/${a.id}`),
      line(applianceKindLabel(a.kind), 16),
      ...(addresses ? [publicLine(addresses)] : []),
    ];
  };

  if (!net) facts.push(i18n.t("infrastructure:path.note.cloudNoNetwork"));
  const seen = new Set<string>();
  while (net && !seen.has(net.id)) {
    seen.add(net.id);
    const vnet = cloudNetworkOf(net, s.appliances);
    steps.push({
      kind: "box",
      stroke: "#7c3aed",
      bg: COL.white,
      wire: "",
      lines: [
        line(net.description || (net.vlan != null ? `VLAN ${net.vlan}` : i18n.t("infrastructure:logical.subnet")), 26, COL.ink, `/networks/${net.id}`),
        line(net.subnet, 20),
        ...(vnet ? [line(vnet.name, 16, "#7c3aed", `/appliances/${vnet.id}`)] : []),
      ],
    });
    const way: ApplianceOverview | null = wayOutOf(net, s.appliances);
    if (!way) {
      stop(i18n.t(net.no_way_out ? "infrastructure:logical.wayNone" : "infrastructure:logical.wayUnknown"));
      facts.push(i18n.t(net.no_way_out ? "infrastructure:path.note.cloudNoWay" : "infrastructure:path.note.cloudUnknown"));
      break;
    }
    steps.push({ kind: "box", stroke: COL.appl, bg: COL.applBg, wire: "", lines: applianceLines(way) });
    if (way.kind === "igw") {
      const first = seen.size === 1;
      steps.push({ kind: "internet", sub: (first && own) || undefined, wire: "" });
      // after a router of ours, its sentence already says the way out
      if (first) facts.push(i18n.t(own ? "infrastructure:path.note.cloudIgw" : "infrastructure:path.note.cloudIgwNoAddress", { name: way.name }));
      break;
    }
    if (way.kind === "natgw") {
      steps.push({ kind: "internet", sub: publicAddressesText(way.public_addresses.map((r) => r.address)) ?? undefined, wire: "" });
      facts.push(i18n.t("infrastructure:path.note.cloudNat", { name: way.name }));
      break;
    }
    facts.push(i18n.t("infrastructure:path.note.cloudRouter", { name: way.name }));
    const lines = routerClouds(m, way).flatMap((c) => (c.uplink ? [uplinkCloud(c.uplink)] : []));
    if (lines.length) {
      steps.push({ kind: "internet", title: lines[0].title, sub: lines[0].sub, wire: "" });
      break;
    }
    // on to the one other subnet of the router that goes somewhere
    const on = [...new Set([way.management_network?.id, ...way.addresses.map((a) => a.network.id)])]
      .flatMap((id) => (id && !seen.has(id) ? [m.networkById.get(id)] : []))
      .filter((n): n is Network => !!n && !!n.way_out_id && n.way_out_id !== way.id);
    if (on.length !== 1) {
      stop(i18n.t("infrastructure:logical.wayUnknown"));
      facts.push(i18n.t("infrastructure:path.note.noWayOut", { name: way.name }));
      break;
    }
    net = on[0];
  }

  // ---- drawing: a row of boxes, a column on a phone --------------------------
  const lineH = (l: Line) => Math.ceil(l.size * 1.25) + 8;
  const sizes = steps.map((st) =>
    st.kind === "internet"
      ? { w: Math.max(300, textW(st.sub ?? "", 14) + 70), h: 150 }
      : { w: Math.max(300, ...st.lines.map((l) => textW(l.text, l.size) + 56)), h: st.lines.reduce((t, l) => t + lineH(l), 36) },
  );
  const widest = Math.max(...sizes.map((z) => z.w));
  const GAP = vertical ? 80 : 130;
  let at = 0;
  steps.forEach((st, i) => {
    const { w, h: hh } = sizes[i];
    const x = vertical ? (widest - w) / 2 : at;
    const y = vertical ? at : -hh / 2;
    if (i > 0) {
      const prev = sizes[i - 1];
      d.line(
        vertical ? [[widest / 2, at - GAP], [widest / 2, at]] : [[at - GAP, 0], [at, 0]],
        { strokeColor: COL.mute, strokeWidth: 3, strokeStyle: st.kind === "internet" || (st.kind === "box" && st.dashed) || !prev ? "dashed" : "solid" },
      );
    }
    if (st.kind === "internet") d.cloud(x + w / 2, y, st.sub, { w, h: hh, size: 32, wired: false, title: st.title });
    else {
      d.rect({ x, y, width: w, height: hh, strokeColor: st.stroke, backgroundColor: st.bg, strokeWidth: 2, strokeStyle: st.dashed ? "dashed" : "solid" });
      let ty = y + 18;
      for (const l of st.lines) {
        d.text({ x: x + 28, y: ty, text: l.text, size: l.size, color: l.color, link: l.link });
        ty += lineH(l);
      }
    }
    at += (vertical ? hh : w) + GAP;
  });

  const top = vertical ? 0 : -Math.max(...sizes.map((z) => z.h)) / 2;
  d.image(0, top - 184, 90);
  d.text({ x: 110, y: top - 174, text: i18n.t("infrastructure:path.title", { host: h.hostname }), size: 36 });
  d.text({ x: 110, y: top - 124, text: i18n.t("infrastructure:scene.fromInventory", { facts: s.site.name }), size: 16, color: COL.mute });
  d.sign(110, top - 98, 16);

  const reached = steps.findIndex((st) => st.kind === "internet");
  return {
    host: h,
    node: null,
    ip,
    vlan: iface?.network?.vlan ?? null,
    gateway: (iface?.network && m.networkById.get(iface.network.id)?.gateway) || null,
    hops: reached > 0 ? reached : null,
    note: facts.join(" "),
  };
}
