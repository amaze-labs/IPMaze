import { z } from "zod";
import { apiFetch } from "@/api/client";

// Passkeys (#663) for local users. The options and the credential are the
// browser's own JSON: `lib/webauthn.ts` turns one into the other.

// Both are pre-session: a 401 is about the passkey, not a lost session.
export async function getPasskeyLoginOptions(): Promise<unknown> {
  return apiFetch<unknown>("/api/login/passkey/options", {
    method: "POST",
    skipAuthEvent: true,
  });
}

export async function verifyPasskeyLogin(credential: unknown): Promise<void> {
  await apiFetch("/api/login/passkey", {
    method: "POST",
    json: { credential },
    skipAuthEvent: true,
  });
}

/** Who is asking, before a way to sign in changes: the password, with a code
 *  when the account has a strong factor, or a passkey's answer to
 *  `getPasskeyProofOptions`. */
export interface IdentityProof {
  password?: string;
  code?: string;
  passkey?: unknown;
}

const PasskeySchema = z.object({
  id: z.string(),
  name: z.string(),
  created_at: z.string(),
  last_used_at: z.string().nullable(),
  backed_up: z.boolean(),
  usable: z.boolean(),
  unusable_reason: z.enum(["address", "algorithm"]).nullable(),
});
export type Passkey = z.infer<typeof PasskeySchema>;

const PasskeyAddedSchema = z.object({
  passkey: PasskeySchema,
  // Only with the account's first strong factor.
  recovery_codes: z.array(z.string()),
});

export async function listPasskeys(): Promise<Passkey[]> {
  return z.array(PasskeySchema).parse(await apiFetch<unknown>("/api/users/me/passkeys"));
}

export async function getPasskeyProofOptions(): Promise<unknown> {
  return apiFetch<unknown>("/api/users/me/passkeys/proof-options", { method: "POST" });
}

/** What the browser needs to make a passkey. Good for five minutes and for one
 *  `addPasskey`, whatever its outcome. */
export async function getNewPasskeyOptions(proof: IdentityProof): Promise<unknown> {
  return apiFetch<unknown>("/api/users/me/passkeys/options", { method: "POST", json: proof });
}

/** Adds the passkey the browser made; returns the recovery codes, if any. */
export async function addPasskey(name: string, credential: unknown): Promise<string[]> {
  return PasskeyAddedSchema.parse(
    await apiFetch<unknown>("/api/users/me/passkeys", {
      method: "POST",
      json: { name, credential },
      replacesSession: true,
    }),
  ).recovery_codes;
}

export async function renamePasskey(id: string, name: string): Promise<void> {
  await apiFetch(`/api/users/me/passkeys/${id}`, { method: "PATCH", json: { name } });
}

export async function removePasskey(id: string, proof: IdentityProof): Promise<void> {
  await apiFetch(`/api/users/me/passkeys/${id}/remove`, { method: "POST", json: proof, replacesSession: true });
}
