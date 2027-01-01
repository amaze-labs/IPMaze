// PoE in words (#583). What a port supplies and what a device needs are
// recorded; whether one is enough for the other comes from the backend
// (`poe_out` / `poe_in` on the read models, `routers/_poe.py`), never here.
import type { ApplianceKind, ApplianceOverview, OverviewPort, PoeInjector, PoeNeed, PoeStandard } from "@/api/schemas";
import i18n, { locale } from "@/i18n";
import { isIntrinsicUplink } from "@/lib/ports";

/** What a port supplies, as one value: `unknown` = it supplies PoE and the
 *  standard is not recorded. */
export type PoeSupply = PoeNeed | "none";

type PoeFields = { poe: boolean; poe_standard?: PoeStandard | null };

export const poeSupply = (p: PoeFields): PoeSupply => (p.poe ? (p.poe_standard ?? "unknown") : "none");
export const poeFields = (v: PoeSupply): { poe: boolean; poe_standard: PoeStandard | null } => ({
  poe: v !== "none",
  poe_standard: v === "none" || v === "unknown" ? null : v,
});

/** An access point's own uplink takes PoE, it never supplies it: a `poe`
 *  recorded there is not drawn as a supply. */
export const suppliesPoe = (p: Pick<OverviewPort, "poe" | "number" | "role">, kind: ApplianceKind) =>
  p.poe && !isIntrinsicUplink(p, kind);

/** The PoE an appliance takes through one of its ports (#634): the port's own,
 *  or — from an offline copy without it — an access point's over its uplink. */
export const takesPoe = (a: Pick<ApplianceOverview, "kind" | "poe_needed">, p: OverviewPort): PoeNeed | null =>
  p.poe_needed ?? (isIntrinsicUplink(p, a.kind) ? a.poe_needed : null) ?? null;

type Ranked = Exclude<PoeStandard, "passive">;
const STANDARD: Record<Ranked, { name: string; ieee: string; watts: number }> = {
  af: { name: "PoE", ieee: "802.3af", watts: 15.4 },
  at: { name: "PoE+", ieee: "802.3at", watts: 30 },
  bt3: { name: "PoE++", ieee: "802.3bt type 3", watts: 60 },
  bt4: { name: "PoE++", ieee: "802.3bt type 4", watts: 90 },
};

/** "PoE+" — the short name, for a chip or a sentence. */
export const poeName = (v: PoeNeed) =>
  v === "unknown" ? "PoE" : v === "passive" ? i18n.t("common:poe.passiveName") : STANDARD[v].name;

/** "PoE+ · 802.3at", with what the port gives at the end when `watts`. */
export function poeLine(v: PoeSupply, watts = false): string {
  if (v === "none" || v === "passive" || v === "unknown") return i18n.t(`common:poe.${v}`);
  const s = STANDARD[v];
  return [s.name, s.ieee, watts && `${s.watts.toLocaleString(locale())} W`].filter(Boolean).join(" · ");
}

/** The two standards a "not enough" sentence compares. Both bt types are
 *  called PoE++, so there the IEEE names tell them apart. */
export function poeShort(need: PoeNeed, have: PoeNeed): { need: string; have: string } {
  const [n, h] = [poeName(need), poeName(have)];
  return n === h && need in STANDARD && have in STANDARD
    ? { need: STANDARD[need as Ranked].ieee, have: STANDARD[have as Ranked].ieee }
    : { need: n, have: h };
}

/** What supplies a device is not enough: the injector on its cable (#749),
 *  else the port at the far end. */
export const shortFrom = (need: PoeNeed, injector: PoeInjector | null | undefined, port: PoeStandard | null | undefined) =>
  injector
    ? i18n.t("common:poe.shortInjector", { name: injector.name, ...poeShort(need, injector.poe_standard ?? "unknown") })
    : i18n.t("common:poe.shortThere", poeShort(need, port ?? "unknown"));
