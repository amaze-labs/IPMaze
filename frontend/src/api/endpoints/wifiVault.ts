import { z } from "zod";
import { apiFetch } from "@/api/client";

// A scope's Wi-Fi vault (#351): what a browser needs to derive the key from
// the passphrase and check it. Useless without the passphrase.
export const WifiVaultSchema = z.object({
  kdf: z.literal("argon2id"),
  memory_kib: z.number().int(),
  iterations: z.number().int(),
  parallelism: z.number().int(),
  salt: z.string(),
  verifier: z.string(),
});
export type WifiVault = z.infer<typeof WifiVaultSchema>;

const WifiVaultStateSchema = z.object({
  enabled: z.boolean(),
  vault: WifiVaultSchema.nullable().optional(),
});
export type WifiVaultState = z.infer<typeof WifiVaultStateSchema>;

/** One Wi-Fi's password as the browser read it, and the one to store. */
export interface WifiPasswordSwap {
  wifi_id: string;
  old: string;
  new: string;
}

type Scope = { tenant?: string | null };

export const wifiVaultKey = (scope: string | null) => ["wifi-vault", scope ?? "personal"] as const;

export async function getWifiVault(opts: Scope = {}): Promise<WifiVaultState> {
  return WifiVaultStateSchema.parse(await apiFetch<unknown>("/api/wifi-vault", opts));
}

/** Switch encryption on, or change the passphrase. */
export async function setWifiVault(vault: WifiVault, passwords: WifiPasswordSwap[], opts: Scope = {}) {
  return WifiVaultStateSchema.parse(
    await apiFetch<unknown>("/api/wifi-vault", { ...opts, method: "PUT", json: { vault, passwords } }),
  );
}

export async function disableWifiVault(passwords: WifiPasswordSwap[], opts: Scope = {}) {
  return WifiVaultStateSchema.parse(
    await apiFetch<unknown>("/api/wifi-vault/disable", { ...opts, method: "POST", json: { passwords } }),
  );
}

/** Lost passphrase: clears every password of the scope. */
export async function resetWifiVault(opts: Scope = {}) {
  return WifiVaultStateSchema.parse(
    await apiFetch<unknown>("/api/wifi-vault/reset", { ...opts, method: "POST" }),
  );
}
