import type { ApplianceKind, Choice, SearchHit } from "@/api/schemas";
import i18n from "@/i18n";
import { AP_UPLINK_PORT_NUMBER, portName } from "@/lib/ports";

/** Where a subnet the workspace has twice is: the API says it only then. */
export function placeText(place: NonNullable<SearchHit["place"]>): string {
  if (place.mesh) return place.overlay ? i18n.t("networks:meshOf", { name: place.overlay }) : i18n.t("networks:mesh");
  return [place.site, place.cloud_network].filter(Boolean).join("  ·  ");
}

/** "nas-01 · enp3s0f0": an interface, or a bond, by the machine it is on. */
export const ownedName = (c: Pick<Choice, "owner" | "name">) => (c.owner ? `${c.owner} · ${c.name}` : c.name);

/** An interface's address, "DHCP" or "no address", and its network. */
export const interfaceWhere = (c: Choice) =>
  [
    c.address ?? (c.addressing === "dhcp" ? "DHCP" : i18n.t(c.hidden ? "common:cantSee" : "common:cable.noAddress")),
    c.subnet,
    c.place && placeText(c.place),
  ]
    .filter(Boolean)
    .join(" · ");

/** `portName` for a picker's row. Only an access point's own uplink has the
 *  place 0, whose role the row leaves out. */
export const choicePortName = (port: NonNullable<Choice["port"]>, kind: string | undefined, opts?: { lower?: boolean }) =>
  portName(
    { ...port, label: port.label ?? null, printed_number: port.printed_number ?? null, number_prefix: port.number_prefix ?? "", role: port.number === AP_UPLINK_PORT_NUMBER ? "uplink" : "access" },
    kind as ApplianceKind | undefined,
    opts,
  );
