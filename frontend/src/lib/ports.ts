import type { AppliancePort } from "@/api/schemas";

/** An access point's uplink is intrinsic (created with the AP, not
 *  deletable) and lives at port number 0 — see the backend's
 *  AP_UPLINK_PORT_NUMBER. */
export const AP_UPLINK_PORT_NUMBER = 0;

export function isIntrinsicUplink(
  port: Pick<AppliancePort, "number" | "role">,
): boolean {
  return port.number === AP_UPLINK_PORT_NUMBER && port.role === "uplink";
}

/** "Uplink" for the intrinsic port, "Port N" otherwise; with the label
 *  appended when asked ("Port 3 · uplink to core"). */
export function portName(
  port: Pick<AppliancePort, "number" | "role" | "label">,
  opts: { withLabel?: boolean } = {},
): string {
  const base = isIntrinsicUplink(port) ? "Uplink" : `Port ${port.number}`;
  return opts.withLabel && port.label ? `${base} · ${port.label}` : base;
}
