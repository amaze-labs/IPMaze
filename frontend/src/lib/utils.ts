import { clsx, type ClassValue } from "clsx";

export function cn(...inputs: ClassValue[]) {
  return clsx(inputs);
}

/** "1 host", "3 hosts", "1,024 addresses" — `many` for irregular plurals. */
export const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString()} ${pluralWord(n, one, many)}`;

/** Just the noun of `plural`, for a count the caller sets itself (a mono
 *  number, a word in between). */
export const pluralWord = (n: number, one: string, many = `${one}s`) => (n === 1 ? one : many);

export function formatUuid(uuid: string, prefixLen = 8, suffixLen = 12): string {
  if (uuid.length <= prefixLen + suffixLen + 1) return uuid;
  return `${uuid.slice(0, prefixLen)}…${uuid.slice(-suffixLen)}`;
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      return true;
    } catch {
      return false;
    }
  }
}

export function getInitials(input: string | null | undefined, fallback = "??"): string {
  if (!input) return fallback;
  const parts = input.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/**
 * Build the de-facto-standard "WIFI:" QR payload that iOS / Android / most
 * Linux scanners recognise as a one-tap join configuration.
 *
 * Format:   WIFI:S:<ssid>;T:<WPA|WEP|nopass>;P:<password>;;
 *
 * Special characters inside the SSID and password ( \ ; , : " ) are escaped
 * with a backslash, per the spec.
 */
export function buildWifiQrPayload(opts: {
  ssid: string;
  security?: string | null;
  password?: string | null;
  hidden?: boolean;
}): string {
  const escape = (s: string) => s.replace(/([\\;,:"])/g, "\\$1");
  const ssid = escape(opts.ssid);

  // The QR spec accepts only "WPA", "WEP" or "nopass".
  // WPA2/WPA3 maps to "WPA" — phones treat that as "any WPA flavour".
  let type: "WPA" | "WEP" | "nopass";
  const sec = (opts.security ?? "").toUpperCase();
  if (!opts.password && sec !== "WEP") {
    type = "nopass";
  } else if (sec === "WEP") {
    type = "WEP";
  } else {
    type = "WPA";
  }

  const password = opts.password && type !== "nopass" ? escape(opts.password) : "";
  const hiddenSuffix = opts.hidden ? "H:true;" : "";
  return `WIFI:S:${ssid};T:${type};P:${password};${hiddenSuffix};`;
}
