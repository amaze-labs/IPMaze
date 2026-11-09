// End-to-end encrypted Wi-Fi passwords (#351): everything that touches the
// passphrase or the key lives here, in the browser. The server stores the
// vault (Argon2id parameters, salt, verifier) and the envelopes, and never
// sees the passphrase nor the key.
//
//   key      = Argon2id(passphrase, salt, vault params) → 32 bytes, imported
//              as a NON-extractable AES-GCM CryptoKey
//   envelope = "ipmzv1:" + b64url(12-byte random IV) + ":" + b64url(AES-256-GCM
//              ciphertext + tag)
//   verifier = the envelope of VERIFIER_TEXT: decrypting it is how a typed
//              passphrase is known right (GCM refuses a wrong key)
import type { WifiVault } from "@/api/endpoints/wifiVault";

export const WIFI_SECRET_PREFIX = "ipmzv1:";
const VERIFIER_TEXT = "ipmaze-wifi-vault";

// RFC 9106's second recommended option, with one lane (no worker threads).
// Stored with the vault, so a later passphrase change can raise them.
const DEFAULT_PARAMS = { kdf: "argon2id", memory_kib: 65536, iterations: 3, parallelism: 1 } as const;

export const isWifiSecret = (v: string | null | undefined): v is string =>
  !!v && v.startsWith(WIFI_SECRET_PREFIX);

/** WebCrypto exists only in a secure context (HTTPS or localhost). */
export const vaultCryptoAvailable = (): boolean =>
  typeof crypto !== "undefined" && !!crypto.subtle;

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64url(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveKey(passphrase: string, v: Omit<WifiVault, "verifier">): Promise<CryptoKey> {
  // Loaded on first use: only a scope that encrypts pays for the WASM.
  const { argon2id } = await import("hash-wasm");
  const raw = await argon2id({
    password: passphrase.normalize("NFC"),
    salt: unb64url(v.salt),
    parallelism: v.parallelism,
    iterations: v.iterations,
    memorySize: v.memory_kib,
    hashLength: 32,
    outputType: "binary",
  });
  return crypto.subtle.importKey("raw", new Uint8Array(raw), "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptSecret(key: CryptoKey, plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plain));
  return `${WIFI_SECRET_PREFIX}${b64url(iv)}:${b64url(new Uint8Array(ct))}`;
}

/** Throws on a wrong key or a tampered envelope. */
export async function decryptSecret(key: CryptoKey, envelope: string): Promise<string> {
  const [iv, ct] = envelope.slice(WIFI_SECRET_PREFIX.length).split(":");
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64url(iv) }, key, unb64url(ct));
  return new TextDecoder().decode(plain);
}

/** A fresh vault for a new passphrase, and its key. */
export async function createVault(passphrase: string): Promise<{ vault: WifiVault; key: CryptoKey }> {
  const salt = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const key = await deriveKey(passphrase, { ...DEFAULT_PARAMS, salt });
  return { vault: { ...DEFAULT_PARAMS, salt, verifier: await encryptSecret(key, VERIFIER_TEXT) }, key };
}

/** The vault's key, or null when the passphrase is wrong. */
export async function openVault(passphrase: string, vault: WifiVault): Promise<CryptoKey | null> {
  const key = await deriveKey(passphrase, vault);
  try {
    return (await decryptSecret(key, vault.verifier)) === VERIFIER_TEXT ? key : null;
  } catch {
    return null;
  }
}

/** HIBP k-anonymity check, straight from the browser: only the first 5 hex
 *  chars of the SHA-1 leave it, and never towards IPMaze — the server holds
 *  the verifier and could narrow a guess with them. Fails open, like the
 *  server's check on account passwords. */
export async function isPassphrasePwned(passphrase: string): Promise<boolean> {
  try {
    const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(passphrase));
    const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
    const res = await fetch(`https://api.pwnedpasswords.com/range/${hex.slice(0, 5)}`, {
      headers: { "Add-Padding": "true" },
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    if (!res.ok) return false;
    const suffix = hex.slice(5);
    return (await res.text()).split("\n").some((line) => {
      const [s, count] = line.trim().split(":");
      return s === suffix && count !== "0"; // padding rows have count 0
    });
  } catch {
    return false;
  }
}
