import type { AppliancePort, ApplianceKind } from "@/api/schemas";
import i18n from "@/i18n";
import { unnumberedIndexes } from "@/lib/panelDraft";

/** An access point's uplink is intrinsic (created with the AP, not
 *  deletable) and lives at port number 0 — see the backend's
 *  AP_UPLINK_PORT_NUMBER. On any OTHER appliance port 0 is an ordinary
 *  port: vendors number their first port 0 or 1 as they please (#135). */
export const AP_UPLINK_PORT_NUMBER = 0;

/**
 * Mirrors the backend's `_is_intrinsic_uplink`, which takes the appliance as
 * well as the port — the number alone never meant anything (#136).
 *
 * `applianceKind` is allowed to be undefined for callers that resolve the
 * appliance by id and may not find it. Unknown is NOT an access point, so an
 * unresolved port is an ordinary one; that is the same answer the lookup
 * failure would produce anyway, since such lists come out empty.
 */
export function isIntrinsicUplink(
  port: Pick<AppliancePort, "number" | "role">,
  applianceKind: ApplianceKind | undefined,
): boolean {
  return (
    applianceKind === "ap" &&
    port.number === AP_UPLINK_PORT_NUMBER &&
    port.role === "uplink"
  );
}

/** What names a port beyond its place: the number printed on the device
 *  (#519), its media, and — from a read model — its rank among the
 *  unnumbered ports of that media on the appliance. */
export type NameablePort = Pick<AppliancePort, "number" | "role" | "label"> & {
  printed_number?: number | null;
  /** What goes before it (#636): "1/2/" in "1/2/1"; "" = nothing. */
  number_prefix?: string | null;
  media?: string | null;
  unnumbered_index?: number | null;
};

/** The number the device prints next to the socket; null = none. Missing
 *  (an offline copy from before #519) it was the number. */
export function printedNumber(port: Pick<NameablePort, "number" | "printed_number">): number | null {
  return port.printed_number === undefined ? port.number : port.printed_number;
}

/** That number as the device says it: "1/2/1" with a prefix (#636), else
 *  "1"; null = none. */
export function printedName(port: Pick<NameablePort, "number" | "printed_number" | "number_prefix">): string | null {
  const printed = printedNumber(port);
  return printed === null ? null : `${port.number_prefix ?? ""}${printed}`;
}

/** What a port is called (#196, #519): the name the user gave it, else
 *  "Uplink" for an AP's intrinsic port, else "Port N" with the number
 *  PRINTED on the device (with a prefix the two alone, "1/2/1", #636),
 *  else its media ("USB", or "SFP+ 2" when several
 *  unnumbered ports share it), else "Unnumbered port". The place
 *  (`number`) is never shown. Twin of the backend's rule in
 *  `routers/_port_name.py`. `lower` for the middle of a sentence
 *  ("port 25", "uplink"); a label is the user's and keeps its case. */
export function portName(
  port: NameablePort,
  applianceKind: ApplianceKind | undefined,
  opts: { lower?: boolean } = {},
): string {
  if (port.label) return port.label;
  if (isIntrinsicUplink(port, applianceKind)) return opts.lower ? "uplink" : "Uplink";
  const printed = printedNumber(port);
  if (printed !== null && port.number_prefix) return printedName(port)!;
  if (printed !== null) {
    return i18n.t(opts.lower ? "appliances:port.nameInline" : "appliances:port.name", { n: printed });
  }
  const n = port.unnumbered_index ?? null;
  if (port.media) return n === null ? port.media : i18n.t("appliances:port.mediaIndexed", { media: port.media, n });
  if (n !== null) {
    return i18n.t(opts.lower ? "appliances:port.unnumberedIndexedInline" : "appliances:port.unnumberedIndexed", { n });
  }
  return i18n.t(opts.lower ? "appliances:port.unnumberedInline" : "appliances:port.unnumbered");
}

/** CRUD port rows (`GET /api/appliances`) carry no `unnumbered_index`:
 *  give each its rank over the appliance's WHOLE port list, so two free
 *  unnumbered SFP+ ports read "SFP+ 1" / "SFP+ 2" in a picker. Rows from a
 *  read model keep the backend's. */
export function rankUnnumbered<P extends AppliancePort>(ports: P[], kind: ApplianceKind | undefined): P[] {
  const rank = unnumberedIndexes(ports, kind);
  return ports.map((p) => (p.unnumbered_index !== undefined ? p : { ...p, unnumbered_index: rank.get(p.id) ?? null }));
}

/** The flat cable shapes (`CabledTo`, `PortPeer`) carry the far port as
 *  `port_*` keys. */
export interface CabledPort {
  port_number: number | null;
  port_label: string | null;
  port_role: AppliancePort["role"] | null;
  port_printed_number?: number | null;
  port_number_prefix?: string | null;
  port_media?: string | null;
  port_unnumbered_index?: number | null;
  appliance_kind: ApplianceKind | null;
}

function cabledAsPort(c: CabledPort & { port_number: number }): NameablePort {
  return {
    number: c.port_number,
    label: c.port_label,
    role: c.port_role ?? "access",
    printed_number: c.port_printed_number,
    number_prefix: c.port_number_prefix,
    media: c.port_media,
    unnumbered_index: c.port_unnumbered_index,
  };
}

/** `portName` for the flat cable shapes. Null when no port is recorded. */
export function cabledPortName(c: CabledPort, opts: { lower?: boolean } = {}): string | null {
  if (c.port_number === null) return null;
  return portName(cabledAsPort({ ...c, port_number: c.port_number }), c.appliance_kind ?? undefined, opts);
}

/** The number of a cable's far port as the device says it ("1/2/1", #636);
 *  null when none (or no port). */
export function cabledPrintedName(c: CabledPort): string | null {
  if (c.port_number === null) return null;
  return printedName(cabledAsPort({ ...c, port_number: c.port_number }));
}

/** A port in a drawing's tight spots: its name, else its printed number
 *  with `prefix` ("p3", "WAN 1"; a number with its own prefix takes only a
 *  word: "1/2/1", "WAN 1/2/1"), else its media ("SFP+ 2"), else "·". */
export function portTag(port: Omit<NameablePort, "role">, prefix = ""): string {
  if (port.label) return port.label;
  const printed = printedName(port);
  if (printed !== null) return `${port.number_prefix && !prefix.endsWith(" ") ? "" : prefix}${printed}`;
  const n = port.unnumbered_index ?? null;
  if (port.media) return n === null ? port.media : `${port.media} ${n}`;
  return n === null ? "·" : `· ${n}`;
}

/** The text a front-panel cell shows (#519): the printed number, else the
 *  media, else "·". Its prefix (#636) is above the cells. MGMT, cellular and the AP uplink are the callers'. */
export function cellMark(port: Pick<NameablePort, "number" | "printed_number" | "media">): string {
  const printed = printedNumber(port);
  if (printed !== null) return String(printed);
  return port.media || "·";
}
