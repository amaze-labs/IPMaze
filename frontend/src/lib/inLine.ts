import type { InLineKind, InLineOverview, InLinePass, PathStep, PathStepInput, PortPeer } from "@/api/schemas";
import { peerLabel } from "@/lib/appliances";
import i18n from "@/i18n";
import type { SearchFields } from "@/lib/inventorySearch";
import { uplinkKind } from "@/lib/uplinks";

/** One step as it is written everywhere: `pp-office 3`, or `inj-meeting` when
 *  there is only one position (#749). */
export const stepText = (s: Pick<PathStep, "name" | "position">) =>
  s.name == null ? i18n.t("common:cantSee") : s.position == null ? s.name : `${s.name} ${s.position}`;

/** The steps of a cable or of a line, in their order. */
export const pathText = (path: Pick<PathStep, "name" | "position">[]) => path.map(stepText).join(" → ");

/** The kinds that take several cables; the others are on one. */
export const manyPositions = (kind: InLineKind) => kind === "patch_panel" || kind === "wall_socket" || kind === "surge_protector";

/** A modem and an ONT are on an Internet line only, an injector on a cable only. */
export const goesOn = (kind: InLineKind, line: boolean) => (line ? kind !== "poe_injector" : kind !== "modem" && kind !== "ont");

/** The positions a path can take on a device: the free ones and its own. */
export function freePositions(d: Pick<InLineOverview, "id" | "positions" | "used">, recorded: PathStep[]): number[] {
  const own = recorded.find((s) => s.device_id === d.id);
  const used = new Set(d.used.filter((n) => !own || n !== (own.position ?? 1)));
  return Array.from({ length: d.positions }, (_, i) => i + 1).filter((n) => !used.has(n));
}

/** Each position said, where the device has more than one. */
export const pathReady = (path: PathStepInput[], devices: Pick<InLineOverview, "id" | "positions">[]) =>
  path.every((s) => s.position != null || (devices.find((d) => d.id === s.device_id)?.positions ?? 1) === 1);

/** What is met along a connection, in the order it is read: a cable from its
 *  first end, a line from the provider. */
export type PassNode =
  | { kind: "peer"; peer: PortPeer }
  | { kind: "line"; text: string }
  | { kind: "step"; step: PathStep };

export function passNodes(p: InLinePass): PassNode[] {
  const steps = p.path.map((step): PassNode => ({ kind: "step", step }));
  const a: PassNode = { kind: "peer", peer: p.a };
  if (p.uplink) return [{ kind: "line", text: p.uplink.carrier ?? uplinkKind(p.uplink) }, ...steps.reverse(), a];
  return [a, ...steps, ...(p.b ? [{ kind: "peer" as const, peer: p.b }] : [])];
}

export const nodeText = (n: PassNode) => (n.kind === "peer" ? peerLabel(n.peer) : n.kind === "line" ? n.text : stepText(n.step));

const peerName = (p: PortPeer | null) => (p?.kind === "host" ? p.hostname : p?.appliance_name) ?? "";

/** The devices an injector powers. */
export const poweredNames = (d: Pick<InLineOverview, "passes">) =>
  d.passes.flatMap((p) => (p.powers ? [peerName(p[p.powers])] : [])).filter(Boolean);

/** Where its connections start, each name once: an appliance before a host. */
export const passOrigins = (d: Pick<InLineOverview, "passes">) => [...new Set(d.passes.map((p) => peerName(p.a)).filter(Boolean))];

export const inLineSearchFields = (d: InLineOverview, siteName: string | undefined): SearchFields => ({
  texts: [d.name, d.model, d.description, siteName],
  ips: [],
  macs: [],
});
