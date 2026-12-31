import { z } from "zod";
import { apiFetch } from "@/api/client";
import {
  ApiToken,
  ApiTokenCreate,
  ApiTokenCreated,
  ApiTokenCreatedSchema,
  ApiTokenSchema,
  TokenAddress,
  TokenAddressSchema,
  User,
  UserSchema,
} from "@/api/schemas";

export interface UserUpdateInput {
  username?: string;
  // `null` clears the field on the backend; `undefined` leaves it
  // untouched (Pydantic exclude_unset distinguishes the two).
  full_name?: string | null;
  email?: string | null;
  avatar_base64?: string | null;
  // Default workspace shown on login: `null` = Personal, else a tenant id
  // the caller is a member of (the backend 422s otherwise).
  default_tenant_id?: string | null;
  /** null = follow the browser. */
  language?: string | null;
  // #306: a local account changing its email confirms with its current
  // password. Never stored.
  current_password?: string;
}

export interface PasswordChangeInput {
  old_password: string;
  new_password: string;
}

/** The account as it is now. `tenant: null`: it is the same in every
 *  workspace, and one without any reads it too. */
export async function getMe(): Promise<User> {
  return UserSchema.parse(await apiFetch<unknown>("/api/users/me", { tenant: null }));
}

export async function updateUser(
  id: string,
  input: UserUpdateInput
): Promise<User> {
  const data = await apiFetch<unknown>(`/api/users/${id}`, {
    method: "PUT",
    json: input,
  });
  return UserSchema.parse(data);
}

export async function changePassword(input: PasswordChangeInput): Promise<void> {
  await apiFetch("/api/users/me/password", {
    method: "POST",
    json: input,
  });
}

// #614: mail the link again, for the pending address or for an email never
// confirmed; and forget the pending one.
export async function sendEmailLink(): Promise<void> {
  await apiFetch("/api/users/me/email-confirmation", { method: "POST" });
}

export async function cancelPendingEmail(): Promise<void> {
  await apiFetch("/api/users/me/email-confirmation", { method: "DELETE" });
}

// Personal API tokens (#319) — browser session only (a token gets 403).
export async function listApiTokens(): Promise<ApiToken[]> {
  const data = await apiFetch<unknown>("/api/users/me/api-tokens");
  return z.array(ApiTokenSchema).parse(data);
}

export async function createApiToken(input: ApiTokenCreate): Promise<ApiTokenCreated> {
  const data = await apiFetch<unknown>("/api/users/me/api-tokens", {
    method: "POST",
    json: input,
  });
  return ApiTokenCreatedSchema.parse(data);
}

// Only what is given changes. The scope only goes down (#386): `read-write` →
// `read`, same token; raising it is a new token (`api_token_scope_raise`).
// null for `limits` = everything, for `expires_at` = never, for `workspaces` =
// every one. An expired token can only be deleted (#741).
export async function updateApiToken(
  id: string,
  changes: Partial<Pick<ApiToken, "name" | "limits" | "expires_at" | "workspaces">> & { scope?: "read" },
): Promise<ApiToken> {
  const data = await apiFetch<unknown>(`/api/users/me/api-tokens/${id}`, {
    method: "PATCH",
    json: changes,
  });
  return ApiTokenSchema.parse(data);
}

// Where a token was used from (#688), the last one first.
export async function listApiTokenAddresses(id: string): Promise<TokenAddress[]> {
  const data = await apiFetch<unknown>(`/api/users/me/api-tokens/${id}/addresses`);
  return z.array(TokenAddressSchema).parse(data);
}

export async function revokeApiToken(id: string): Promise<void> {
  await apiFetch(`/api/users/me/api-tokens/${id}`, { method: "DELETE" });
}
