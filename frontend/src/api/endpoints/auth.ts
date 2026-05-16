import { z } from "zod";
import { apiFetch } from "@/api/client";

// Mirror of `GET /api/auth/config` on the backend. The OIDC sub-object is
// only present when mode === "oidc"; we keep it optional in both shapes so
// callers can `if (config.mode === "oidc")` and narrow safely.
const AuthConfigSchema = z.object({
  mode: z.enum(["local", "oidc"]),
  oidc: z
    .object({
      button_label: z.string(),
    })
    .optional(),
});

export type AuthConfig = z.infer<typeof AuthConfigSchema>;

export async function getAuthConfig(): Promise<AuthConfig> {
  const data = await apiFetch<unknown>("/api/auth/config");
  return AuthConfigSchema.parse(data);
}

// Mirror of `GET /api/auth/password-policy`. NIST SP 800-63B Rev 4 is
// length-only; `min_length` is null whenever the policy is disabled
// (so the SPA can render "no policy" without inferring it from enabled).
export interface PasswordPolicy {
  enabled: boolean;
  min_length: number | null;
}

export async function getPasswordPolicy(): Promise<PasswordPolicy> {
  return apiFetch<PasswordPolicy>("/api/auth/password-policy");
}

// `/api/version` — returns the image version baked in via the
// Dockerfile ARG. `null` in dev (or when nothing was set at build
// time) so the sidebar can hide the tag entirely.
export interface AppVersion {
  version: string | null;
}

export async function getAppVersion(): Promise<AppVersion> {
  return apiFetch<AppVersion>("/api/version");
}
