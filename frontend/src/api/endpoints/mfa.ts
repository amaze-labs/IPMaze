import { z } from "zod";
import { apiFetch } from "@/api/client";

// Two-factor authentication (TOTP + recovery codes) for local users.
// Management routes need a cookie session; `verifyMfaLogin` completes a
// login that `/api/login` left pending (the `mfa_pending` cookie).

const MfaStatusSchema = z.object({
  enabled: z.boolean(),
  enabled_at: z.string().nullable(),
  // null while disabled.
  recovery_codes_remaining: z.number().nullable(),
});
export type MfaStatus = z.infer<typeof MfaStatusSchema>;

const MfaSetupSchema = z.object({
  secret: z.string(),
  otpauth_uri: z.string(),
});
export type MfaSetup = z.infer<typeof MfaSetupSchema>;

const RecoveryCodesSchema = z.object({
  recovery_codes: z.array(z.string()),
});

const MfaLoginSchema = z.object({
  username: z.string(),
  recovery_codes_remaining: z.number().nullable(),
});
export type MfaLoginResult = z.infer<typeof MfaLoginSchema>;

export async function getMfaStatus(): Promise<MfaStatus> {
  return MfaStatusSchema.parse(await apiFetch<unknown>("/api/users/me/mfa"));
}

export async function setupMfa(password: string): Promise<MfaSetup> {
  return MfaSetupSchema.parse(
    await apiFetch<unknown>("/api/users/me/mfa/setup", {
      method: "POST",
      json: { password },
    }),
  );
}

export async function enableMfa(code: string): Promise<string[]> {
  return RecoveryCodesSchema.parse(
    await apiFetch<unknown>("/api/users/me/mfa/enable", {
      method: "POST",
      json: { code },
    }),
  ).recovery_codes;
}

export async function disableMfa(password: string, code: string): Promise<void> {
  await apiFetch("/api/users/me/mfa/disable", {
    method: "POST",
    json: { password, code },
  });
}

export async function regenerateRecoveryCodes(code: string): Promise<string[]> {
  return RecoveryCodesSchema.parse(
    await apiFetch<unknown>("/api/users/me/mfa/recovery-codes", {
      method: "POST",
      json: { code },
    }),
  ).recovery_codes;
}

export async function verifyMfaLogin(code: string): Promise<MfaLoginResult> {
  // Pre-session: a 401 here is "wrong code" / "challenge expired", not a
  // lost session — don't fire the global unauthorized event.
  return MfaLoginSchema.parse(
    await apiFetch<unknown>("/api/login/mfa", {
      method: "POST",
      json: { code },
      skipAuthEvent: true,
    }),
  );
}
