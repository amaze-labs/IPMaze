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
