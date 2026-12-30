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
  TenantToken,
  TenantTokenSchema,
  TenantTokenCreate,
  TenantTokenCreated,
  TenantTokenCreatedSchema,
  TokenAddress,
  TokenAddressSchema,
  InvitationCreate,
  TenantInvitation,
  TenantInvitationSchema,
  SiteAccessSchema,
} from "@/api/schemas";

// GET /api/tenants — tenants the caller belongs to (with their role).
export async function listTenants(): Promise<TenantWithRole[]> {
  const data = await apiFetch<unknown>("/api/tenants");
  return z.array(TenantWithRoleSchema).parse(data);
}

// POST /api/tenants — create a tenant (caller becomes its owner).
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

// DELETE /api/tenants/{id} — owners only.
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

// POST /api/tenants/{id}/invitations — admin-only. Invite by username OR
// email; posting the same identifier again replaces the pending one (resend).
export async function createTenantInvitation(
  tenantId: string,
  input: InvitationCreate,
): Promise<TenantInvitation> {
  const data = await apiFetch<unknown>(
    `/api/tenants/${tenantId}/invitations`,
    { method: "POST", json: input },
  );
  return TenantInvitationSchema.parse(data);
}

// GET /api/tenants/{id}/invitations — admin-only. The pending ones.
export async function listTenantInvitations(
  tenantId: string,
): Promise<TenantInvitation[]> {
  const data = await apiFetch<unknown>(`/api/tenants/${tenantId}/invitations`);
  return z.array(TenantInvitationSchema).parse(data);
}

// DELETE /api/tenants/{id}/invitations/{invId} — admin-only. Cancel.
export async function cancelTenantInvitation(
  tenantId: string,
  invitationId: string,
): Promise<void> {
  await apiFetch(`/api/tenants/${tenantId}/invitations/${invitationId}`, {
    method: "DELETE",
  });
}

// Require two-factor of every member (#414): admin, browser session.
export async function setTenantMfaPolicy(id: string, requireMfa: boolean): Promise<Tenant> {
  const data = await apiFetch<unknown>(`/api/tenants/${id}/mfa-policy`, {
    method: "PUT",
    json: { require_mfa: requireMfa },
  });
  return TenantSchema.parse(data);
}

// PATCH /api/tenants/{id}/members/{userId} — admin-only, on an owner owners
// only. Change role; one that isn't admin takes the owner's mark away too.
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

// The same route: what a viewer or a manager can see and until when (#742).
// Only what is given changes; null = everything, never.
export async function updateTenantMemberAccess(
  tenantId: string,
  userId: string,
  changes: Partial<Pick<TenantMember, "access_ends_at" | "sites">>,
): Promise<TenantMember> {
  const data = await apiFetch<unknown>(
    `/api/tenants/${tenantId}/members/${userId}`,
    { method: "PATCH", json: changes },
  );
  return TenantMemberSchema.parse(data);
}

// PUT /api/tenants/{id}/owners/{userId} — owners only. Make a member an owner
// (and an admin).
export async function addTenantOwner(tenantId: string, userId: string): Promise<TenantMember> {
  const data = await apiFetch<unknown>(`/api/tenants/${tenantId}/owners/${userId}`, { method: "PUT" });
  return TenantMemberSchema.parse(data);
}

// DELETE /api/tenants/{id}/owners/{userId} — owners only. They stay an admin.
export async function removeTenantOwner(tenantId: string, userId: string): Promise<TenantMember> {
  const data = await apiFetch<unknown>(`/api/tenants/${tenantId}/owners/${userId}`, { method: "DELETE" });
  return TenantMemberSchema.parse(data);
}

// DELETE /api/tenants/{id}/members/{userId} — admin-only (on an owner, owners
// only) OR self-removal.
export async function removeTenantMember(
  tenantId: string,
  userId: string,
): Promise<void> {
  await apiFetch(`/api/tenants/${tenantId}/members/${userId}`, {
    method: "DELETE",
  });
}

// ---------------------------------------------------------------------
// Service-account tokens — all admin-only, path-addressed (no X-Tenant-ID).
// ---------------------------------------------------------------------

// GET /api/tenants/{id}/tokens — admin-only. Hints, never the tokens (#323).
export async function listTenantTokens(
  tenantId: string,
): Promise<TenantToken[]> {
  const data = await apiFetch<unknown>(`/api/tenants/${tenantId}/tokens`);
  return z.array(TenantTokenSchema).parse(data);
}

// POST /api/tenants/{id}/tokens — admin-only. Mint a manager/viewer token;
// the response is the only place the token is ever shown.
export async function createTenantToken(
  tenantId: string,
  input: TenantTokenCreate,
): Promise<TenantTokenCreated> {
  const data = await apiFetch<unknown>(`/api/tenants/${tenantId}/tokens`, {
    method: "POST",
    json: input,
  });
  return TenantTokenCreatedSchema.parse(data);
}

// PATCH /api/tenants/{id}/tokens/{tokenId} — admin-only. Only what is given
// changes; null for `limits` = everything, for `expires_at` = never (#741),
// for `sites` = every one (#742).
export async function updateTenantToken(
  tenantId: string,
  tokenId: string,
  changes: Partial<Pick<TenantToken, "name" | "role" | "limits" | "expires_at" | "sites">>,
): Promise<TenantToken> {
  const data = await apiFetch<unknown>(`/api/tenants/${tenantId}/tokens/${tokenId}`, {
    method: "PATCH",
    json: changes,
  });
  return TenantTokenSchema.parse(data);
}

// GET /api/tenants/{id}/tokens/{tokenId}/addresses — admin-only. Where a token
// was used from (#688), the last one first.
export async function listTenantTokenAddresses(tenantId: string, tokenId: string): Promise<TokenAddress[]> {
  const data = await apiFetch<unknown>(`/api/tenants/${tenantId}/tokens/${tokenId}/addresses`);
  return z.array(TokenAddressSchema).parse(data);
}

// DELETE /api/tenants/{id}/tokens/{tokenId} — admin-only. Revoke a token.
export async function deleteTenantToken(
  tenantId: string,
  tokenId: string,
): Promise<void> {
  await apiFetch(`/api/tenants/${tenantId}/tokens/${tokenId}`, {
    method: "DELETE",
  });
}

// GET /api/site-access: what the caller's access to the ACTIVE workspace is kept
// to (#742).
export async function getSiteAccess() {
  return SiteAccessSchema.parse(await apiFetch<unknown>("/api/site-access"));
}
