import { z } from "zod";
import { apiFetch } from "@/api/client";
import { forgetWifiSecrets } from "@/api/offlineCache";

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

// Every write below swaps the scope's passwords, so the ones in the offline
// copy go with it (#544) — on an error too: an answer lost on the way back says
// nothing about what the server did.
async function swap(path: string, tenant: string | null, init: { method: string; json?: unknown }) {
  try {
    return WifiVaultStateSchema.parse(await apiFetch<unknown>(path, { ...init, tenant }));
  } finally {
    await forgetWifiSecrets(tenant);
  }
}

type SwapScope = { tenant: string | null };

/** Switch encryption on, or change the passphrase. */
export const setWifiVault = (vault: WifiVault, passwords: WifiPasswordSwap[], { tenant }: SwapScope) =>
  swap("/api/wifi-vault", tenant, { method: "PUT", json: { vault, passwords } });

export const disableWifiVault = (passwords: WifiPasswordSwap[], { tenant }: SwapScope) =>
  swap("/api/wifi-vault/disable", tenant, { method: "POST", json: { passwords } });

/** Lost passphrase: clears every password of the scope. */
export const resetWifiVault = ({ tenant }: SwapScope) => swap("/api/wifi-vault/reset", tenant, { method: "POST" });
