import { apiFetch } from "@/api/client";

// Custom sidebar links configured by the operator (`UI_NAV_LINKS`):
// whatever sits next to IPMaze — Grafana, a wiki, the router, a billing
// page. Rendered as plain links at the bottom of the sidebar.

export interface NavLink {
  label: string;
  href: string;
  /** Optional lucide icon name; the Sidebar maps the ones it knows. */
  icon: string | null;
}

export async function getNavLinks(): Promise<NavLink[]> {
  const data = await apiFetch<{ links: NavLink[] }>("/api/ui/links");
  return data.links;
}
