import { apiFetch } from "@/api/client";

export interface DeletePersonalResult {
  status: "ok";
  deleted_scope: "personal";
}

/**
 * Wipe the caller's PERSONAL workspace (rows with tenant_id NULL). Always
 * sends `{ tenant: null }` so it targets Personal scope even when a tenant is
 * active in the SPA. Does not delete the account or any tenant data.
 */
export async function deletePersonalWorkspace(): Promise<DeletePersonalResult> {
  return apiFetch<DeletePersonalResult>("/api/personal", {
    method: "DELETE",
    tenant: null,
  });
}
