import { apiFetch } from "@/api/client";
import { User, UserSchema } from "@/api/schemas";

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
  // #294: hide Personal from the UI. Needs an empty Personal (409) and a
  // tenant as the default after the update (422) — send both together.
  hide_personal_workspace?: boolean;
  // #306: a local account changing its email confirms with its current
  // password. Never stored.
  current_password?: string;
}

export interface PasswordChangeInput {
  old_password: string;
  new_password: string;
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

export interface ApiTokenResponse {
  token: string | null;
}

export async function getApiToken(): Promise<ApiTokenResponse> {
  return apiFetch<ApiTokenResponse>("/api/users/me/api-token");
}

export async function resetApiToken(): Promise<ApiTokenResponse> {
  return apiFetch<ApiTokenResponse>("/api/users/me/api-token/reset", {
    method: "POST",
  });
}

export async function revokeApiToken(): Promise<void> {
  await apiFetch("/api/users/me/api-token", { method: "DELETE" });
}
