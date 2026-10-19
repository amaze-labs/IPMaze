import { apiFetch } from "@/api/client";

/** #240: the hosts carrying a label, as an Ansible inventory or an
 *  `ssh_config` include, built by the backend. */
export type InventoryKind = "ansible" | "ssh-config";

export function getInventory(kind: InventoryKind, label: string): Promise<string> {
  return apiFetch<string>(`/api/inventory/${kind}`, { query: { label }, text: true });
}
