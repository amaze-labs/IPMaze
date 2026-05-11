import { clsx, type ClassValue } from "clsx";

export function cn(...inputs: ClassValue[]) {
  return clsx(inputs);
}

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
 * Format Mbps in a human-readable way: switches to Gbps for >= 1000.
 * E.g. 100 → "100 Mbps", 1000 → "1 Gbps", 1500 → "1.5 Gbps".
 */
export function formatBandwidth(mbps: number): string {
  if (mbps >= 1000) {
    const gbps = mbps / 1000;
    return `${gbps % 1 === 0 ? gbps : gbps.toFixed(1)} Gbps`;
  }
  return `${mbps % 1 === 0 ? mbps : mbps.toFixed(1)} Mbps`;
}
