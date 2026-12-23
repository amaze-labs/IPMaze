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
  Router,
  Smartphone,
  Tv,
  type LucideIcon,
} from "lucide-react";

import { HOST_ROLES, type HostRole } from "@/api/schemas";
import i18n from "@/i18n";

const ROLE_ICON: Record<HostRole, LucideIcon> = {
  server: HardDrive,
  router: Router,
  storage: Database,
  power: BatteryCharging,
  workstation: Monitor,
  printer: Printer,
  media: Tv,
  surveillance: Cctv,
  smart_home: Lightbulb,
  mobile: Smartphone,
  other: Box,
};

export const ROLE_META = Object.fromEntries(
  HOST_ROLES.map((r) => [
    r,
    {
      get label() {
        return i18n.t(`hosts:roles.${r}.label`);
      },
      get group() {
        return i18n.t(`hosts:roles.${r}.group`);
      },
      icon: ROLE_ICON[r],
    },
  ]),
) as Record<HostRole, { readonly label: string; readonly group: string; icon: LucideIcon }>;

/** Sub-group order: the catalogue's own, "Not set" (null) after it. */
export const roleRank = (role: HostRole | null): number =>
  role === null ? HOST_ROLES.length : HOST_ROLES.indexOf(role);

/** What a role is for, shown under the picker. */
export const roleHint = (r: HostRole): string => i18n.t(`hosts:roles.${r}.hint`);
