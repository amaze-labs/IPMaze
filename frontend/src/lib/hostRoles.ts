/**
 * A host's role (#211): its name, the Standalone sub-group it heads in the
 * Hosts tree, and its glyph. The one place a role is worded or drawn.
 */
import {
  BatteryCharging,
  Box,
  Cctv,
  Database,
  HardDrive,
  Lightbulb,
  Monitor,
  Printer,
  Smartphone,
  Tv,
  type LucideIcon,
} from "lucide-react";

import { HOST_ROLES, type HostRole } from "@/api/schemas";

export const ROLE_META: Record<HostRole, { label: string; group: string; icon: LucideIcon }> = {
  server: { label: "Server", group: "Servers", icon: HardDrive },
  storage: { label: "Storage", group: "Storage", icon: Database },
  power: { label: "Power", group: "Power", icon: BatteryCharging },
  workstation: { label: "Workstation", group: "Workstations", icon: Monitor },
  printer: { label: "Printer", group: "Printers", icon: Printer },
  media: { label: "Media", group: "Media", icon: Tv },
  surveillance: { label: "Surveillance", group: "Surveillance", icon: Cctv },
  smart_home: { label: "Smart home", group: "Smart home", icon: Lightbulb },
  mobile: { label: "Mobile", group: "Mobile", icon: Smartphone },
  other: { label: "Other", group: "Other", icon: Box },
};

/** Sub-group order: the catalogue's own, "Not set" (null) after it. */
export const roleRank = (role: HostRole | null): number =>
  role === null ? HOST_ROLES.length : HOST_ROLES.indexOf(role);

/** What a role is for, shown under the picker. */
export const ROLE_HINT: Record<HostRole, string> = {
  server: "Runs services: a hypervisor node, an appliance box, a utility host",
  storage: "A NAS or a storage array",
  power: "A UPS or a PDU",
  workstation: "A desktop or a laptop",
  printer: "A printer or a scanner",
  media: "A TV, a streamer or a speaker",
  surveillance: "A camera, an NVR or a doorbell",
  smart_home: "A plug, a switch, a sensor, a bridge",
  mobile: "A phone or a tablet",
  other: "Anything else",
};
