import type { NetworkUsage } from "@/api/schemas";

export type UtilizationTone = "success" | "warning" | "danger";

/** Used addresses of one network, as the backend counts them (#163): static
 *  allocations plus the DHCP clients, capped at the pool. The pool itself is
 *  capacity, not usage. Never re-derive it from the parts. */
export const usedOf = (u: NetworkUsage) => u.used;

/** Full is the backend's fact (#163): no static address left outside the
 *  pool AND no lease left in it. `next_ip == null` alone is NOT full. */
export const isFull = (u: NetworkUsage) => u.full;

export function utilizationPercent(u: NetworkUsage): number {
  if (u.usable <= 0) return 0;
  return Math.round((usedOf(u) / u.usable) * 100);
}

export function utilizationTone(pct: number): UtilizationTone {
  if (pct >= 100) return "danger";
  if (pct >= 85) return "warning";
  return "success";
}

/** Σused / Σusable — a group's percentage, not the mean of its rows'. */
export function aggregateUsage(list: NetworkUsage[]): { used: number; usable: number; percent: number } {
  const used = list.reduce((s, u) => s + usedOf(u), 0);
  const usable = list.reduce((s, u) => s + u.usable, 0);
  return { used, usable, percent: usable ? Math.round((used / usable) * 100) : 0 };
}
