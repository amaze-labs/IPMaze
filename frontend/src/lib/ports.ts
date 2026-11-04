import type { AppliancePort, ApplianceKind } from "@/api/schemas";
import i18n from "@/i18n";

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

/** What a port is called (#196): the name the user gave it, else "Uplink"
 *  for an AP's intrinsic port, else "Port N". A named port is never called
 *  by its number — the number is its PLACE (front-panel cells, layout
 *  ranges), not its name. `lower` for the middle of a sentence ("port 25",
 *  "uplink"); a label is the user's and keeps its case. */
export function portName(
  port: Pick<AppliancePort, "number" | "role" | "label">,
  applianceKind: ApplianceKind | undefined,
  opts: { lower?: boolean } = {},
): string {
  if (port.label) return port.label;
  if (isIntrinsicUplink(port, applianceKind)) return opts.lower ? "uplink" : "Uplink";
  return i18n.t(opts.lower ? "appliances:port.nameInline" : "appliances:port.name", { n: port.number });
}

/** `portName` for the flat cable shapes (`CabledTo`, `PortPeer`), which
 *  carry the far port as `port_number` / `port_label` / `port_role`. Null
 *  when no port is recorded. */
export function cabledPortName(
  c: {
    port_number: number | null;
    port_label: string | null;
    port_role: AppliancePort["role"] | null;
    appliance_kind: ApplianceKind | null;
  },
  opts: { lower?: boolean } = {},
): string | null {
  if (c.port_number === null) return null;
  return portName(
    { number: c.port_number, label: c.port_label, role: c.port_role ?? "access" },
    c.appliance_kind ?? undefined,
    opts,
  );
}

/** A port in a drawing's tight spots: its name, else its bare number with
 *  `prefix` ("p3", "WAN 1"). */
export function portTag(port: Pick<AppliancePort, "number" | "label">, prefix = ""): string {
  return port.label || `${prefix}${port.number}`;
}
