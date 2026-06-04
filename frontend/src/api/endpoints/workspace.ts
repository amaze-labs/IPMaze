import { apiFetch } from "@/api/client";
import { Tenant, TenantSchema, TenantCreate } from "@/api/schemas";

export interface DeletePersonalResult {
  status: "ok";
  deleted_scope: "personal";
}

export interface ConvertToPersonalResult {
  status: "ok";
  converted_to: "personal";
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

/**
 * Promote the caller's personal workspace into a new shared tenant (caller
 * becomes admin; all personal data moves into the tenant). `{ tenant: null }`
 * targets personal scope regardless of the active workspace.
 */
export async function convertPersonalToTenant(
  input: TenantCreate,
): Promise<Tenant> {
  const data = await apiFetch<unknown>("/api/personal/convert-to-tenant", {
    method: "POST",
    json: input,
    tenant: null,
  });
  return TenantSchema.parse(data);
}

/**
 * Demote a tenant back into the caller's (empty) personal workspace: moves
 * the tenant's data to personal, drops members + tokens, deletes the tenant.
 * Admin-only; 409 if the personal workspace isn't empty.
 */
export async function convertTenantToPersonal(
  tenantId: string,
): Promise<ConvertToPersonalResult> {
  return apiFetch<ConvertToPersonalResult>(
    `/api/tenants/${tenantId}/convert-to-personal`,
    { method: "POST", tenant: null },
  );
}
