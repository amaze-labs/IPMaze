import { z } from "zod";
import { apiFetch } from "@/api/client";

// Mirror of `GET /api/auth/config` on the backend. The OIDC sub-object is
// only present when mode === "oidc"; we keep it optional in both shapes so
// callers can `if (config.mode === "oidc")` and narrow safely.
const AuthConfigSchema = z.object({
  mode: z.enum(["local", "oidc"]),
  // Hard false in OIDC mode (the IdP owns provisioning); in local mode it
  // mirrors the backend REGISTRATION_ENABLED env. `catch` keeps an older
  // backend (no flag in the payload) rendering the signup link as before.
  registration_enabled: z.boolean().catch(true),
  // "Forgot password?" is shown only when the backend can send email.
  password_reset_enabled: z.boolean().catch(false),
  // A new address waits for the link sent to it (#614).
  email_confirmation_enabled: z.boolean().catch(false),
  // Every local account must carry an email (#585); false with OIDC.
  email_required: z.boolean().catch(false),
  // Passkeys (#663) need a usable PUBLIC_BASE_URL; false with OIDC.
  passkeys_enabled: z.boolean().catch(false),
  oidc: z
    .object({
      button_label: z.string(),
      profile_editing_enabled: z.boolean(),
    })
    .optional(),
});

export type AuthConfig = z.infer<typeof AuthConfigSchema>;

export async function getAuthConfig(): Promise<AuthConfig> {
  // `skipAuthEvent`: this endpoint is public and pre-login. A 401 here
  // (e.g. proxy hiccup) must not nuke the AuthContext user.
  const data = await apiFetch<unknown>("/api/auth/config", {
    skipAuthEvent: true,
  });
  return AuthConfigSchema.parse(data);
}

// Mirror of `GET /api/auth/password-policy`. NIST SP 800-63B Rev 4 is
// length-only; `min_length` is null whenever the policy is disabled
// (so the SPA can render "no policy" without inferring it from enabled).
// `breach_check_enabled` is an opt-in server-side HaveIBeenPwned check;
// when on, the SPA renders a small note so the user knows submit may
// also be rejected on the breach result (the check itself stays
// server-side, fail-open on HIBP downtime).
export interface PasswordPolicy {
  enabled: boolean;
  min_length: number | null;
  breach_check_enabled: boolean;
}

export async function getPasswordPolicy(): Promise<PasswordPolicy> {
  // Public endpoint (no `Depends(verify_jwt)` in the backend route).
  return apiFetch<PasswordPolicy>("/api/auth/password-policy", {
    skipAuthEvent: true,
  });
}

// `/api/version` — returns the image version baked in via the
// Dockerfile ARG. `null` in dev (or when nothing was set at build
// time) so the sidebar can hide the tag entirely.
export interface AppVersion {
  version: string | null;
}

export async function getAppVersion(): Promise<AppVersion> {
  // Public — same rationale as `getAuthConfig`.
  return apiFetch<AppVersion>("/api/version", { skipAuthEvent: true });
}

// Password recovery (local auth, SMTP configured). Both are public and
// deliberately uninformative: the request endpoint answers the same
// message whether or not an account matched.
export async function requestPasswordReset(identifier: string): Promise<void> {
  await apiFetch("/api/auth/password-reset/request", {
    method: "POST",
    json: { identifier },
    skipAuthEvent: true,
  });
}

export async function confirmPasswordReset(
  token: string,
  newPassword: string,
): Promise<void> {
  await apiFetch("/api/auth/password-reset/confirm", {
    method: "POST",
    json: { token, new_password: newPassword },
    skipAuthEvent: true,
  });
}

// An emailed confirmation link (#614), public: the link is the credential.
// Reading it confirms nothing, so a mail scanner that opens it doesn't either.
export interface EmailLink {
  username: string;
  email: string;
  /** Another account has this address, never confirmed: it loses it. */
  moves: boolean;
}

export async function lookupEmailLink(token: string): Promise<EmailLink> {
  return apiFetch<EmailLink>("/api/auth/email-confirmation/lookup", {
    method: "POST",
    json: { token },
    skipAuthEvent: true,
  });
}

export async function confirmEmail(token: string): Promise<void> {
  await apiFetch("/api/auth/email-confirmation/confirm", {
    method: "POST",
    json: { token },
    skipAuthEvent: true,
  });
}
