import type { NetworkUsage } from "@/api/schemas";

export type UtilizationTone = "success" | "warning" | "danger";

/** Allocated addresses of one network: DHCP clients have no address and never count. */
export const allocatedOf = (u: NetworkUsage) => u.hosts + u.vips + u.appliances + u.gateway;

export function utilizationPercent(u: NetworkUsage): number {
  if (u.usable <= 0) return 0;
  return Math.round((allocatedOf(u) / u.usable) * 100);
}

export function utilizationTone(pct: number): UtilizationTone {
  if (pct >= 100) return "danger";
  if (pct >= 85) return "warning";
  return "success";
}

/** Σallocated / Σusable — a group's percentage, not the mean of its rows'. */
export function aggregateUsage(list: NetworkUsage[]): { allocated: number; usable: number; percent: number } {
  const allocated = list.reduce((s, u) => s + allocatedOf(u), 0);
  const usable = list.reduce((s, u) => s + u.usable, 0);
  return { allocated, usable, percent: usable ? Math.round((allocated / usable) * 100) : 0 };
}
