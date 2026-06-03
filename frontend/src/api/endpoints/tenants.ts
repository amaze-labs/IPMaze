import { z } from "zod";
import { apiFetch } from "@/api/client";
import {
  Tenant,
  TenantSchema,
  TenantWithRole,
  TenantWithRoleSchema,
  TenantMember,
  TenantMemberSchema,
  TenantCreate,
  TenantUpdate,
  TenantRole,
} from "@/api/schemas";

// GET /api/tenants — tenants the caller belongs to (with their role).
export async function listTenants(): Promise<TenantWithRole[]> {
  const data = await apiFetch<unknown>("/api/tenants");
  return z.array(TenantWithRoleSchema).parse(data);
}

// POST /api/tenants — create a tenant (caller becomes admin).
export async function createTenant(input: TenantCreate): Promise<Tenant> {
  const data = await apiFetch<unknown>("/api/tenants", {
    method: "POST",
    json: input,
  });
  return TenantSchema.parse(data);
}

// GET /api/tenants/{id}
export async function getTenant(id: string): Promise<Tenant> {
  const data = await apiFetch<unknown>(`/api/tenants/${id}`);
  return TenantSchema.parse(data);
}

// PUT /api/tenants/{id} — admin-only.
export async function updateTenant(
  id: string,
  input: TenantUpdate,
): Promise<Tenant> {
  const data = await apiFetch<unknown>(`/api/tenants/${id}`, {
    method: "PUT",
    json: input,
  });
  return TenantSchema.parse(data);
}

// DELETE /api/tenants/{id} — admin-only.
export async function deleteTenant(id: string): Promise<void> {
  await apiFetch(`/api/tenants/${id}`, { method: "DELETE" });
}

// GET /api/tenants/{id}/members — any member.
export async function listTenantMembers(
  tenantId: string,
): Promise<TenantMember[]> {
  const data = await apiFetch<unknown>(`/api/tenants/${tenantId}/members`);
  return z.array(TenantMemberSchema).parse(data);
}

// POST /api/tenants/{id}/members — admin-only. Add by username OR email.
export async function addTenantMember(
  tenantId: string,
  input: { identifier: string; role: TenantRole },
): Promise<TenantMember> {
  const data = await apiFetch<unknown>(`/api/tenants/${tenantId}/members`, {
    method: "POST",
    json: input,
  });
  return TenantMemberSchema.parse(data);
}

// PATCH /api/tenants/{id}/members/{userId} — admin-only. Change role.
export async function updateTenantMemberRole(
  tenantId: string,
  userId: string,
  role: TenantRole,
): Promise<TenantMember> {
  const data = await apiFetch<unknown>(
    `/api/tenants/${tenantId}/members/${userId}`,
    { method: "PATCH", json: { role } },
  );
  return TenantMemberSchema.parse(data);
}

// DELETE /api/tenants/{id}/members/{userId} — admin-only OR self-removal.
export async function removeTenantMember(
  tenantId: string,
  userId: string,
): Promise<void> {
  await apiFetch(`/api/tenants/${tenantId}/members/${userId}`, {
    method: "DELETE",
  });
}
