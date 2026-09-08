import type { AppliancePort, ApplianceKind } from "@/api/schemas";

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

/** "Uplink" for an AP's intrinsic port, "Port N" otherwise; with the label
 *  appended when asked ("Port 3 · uplink to core"). */
export function portName(
  port: Pick<AppliancePort, "number" | "role" | "label">,
  applianceKind: ApplianceKind | undefined,
  opts: { withLabel?: boolean } = {},
): string {
  const base = isIntrinsicUplink(port, applianceKind)
    ? "Uplink"
    : `Port ${port.number}`;
  return opts.withLabel && port.label ? `${base} · ${port.label}` : base;
}
