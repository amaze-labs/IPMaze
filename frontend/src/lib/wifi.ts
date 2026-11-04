/* Small Wi-Fi rules shared by the cards, the join sheet and the detail. */

import i18n from "@/i18n";

/** The `band` column is a comma-joined list ("2.4 Ghz,5 Ghz"). */
export function parseBands(band: string | null | undefined): string[] {
  return (band ?? "")
    .split(",")
    .map((b) => b.trim())
    .filter(Boolean);
}

/** "2.4 Ghz" → "2.4": the chips say GHz once, in their own style. */
export const bandNumber = (band: string) => band.replace(/\s*ghz$/i, "");

/** Security as the cards group it. `null` security means an open network
 *  (password and security imply each other, see WifiSchema). */
export type SecurityGroup = "wpa3" | "wpa2" | "legacy" | "open";

export function securityGroup(security: string | null | undefined): SecurityGroup {
  if (!security) return "open";
  if (security.includes("WPA3")) return "wpa3";
  if (security === "WPA2") return "wpa2";
  return "legacy";
}

export const SECURITY_GROUPS: { id: SecurityGroup; label: () => string }[] = [
  { id: "wpa3", label: () => "WPA3" },
  { id: "wpa2", label: () => "WPA2" },
  { id: "legacy", label: () => "WEP/WPA" },
  { id: "open", label: () => i18n.t("wifis:security.open") },
];

/** Strongest first, for the Security sort. */
export const SECURITY_RANK: Record<SecurityGroup, number> = { wpa3: 0, wpa2: 1, legacy: 2, open: 3 };

export type PasswordRun = { kind: "digit" | "symbol" | "letter"; text: string };

/** A password cut into runs of digits, symbols and letters, so the join
 *  sheet can colour them apart: read aloud, "l" vs "1" and "O" vs "0"
 *  stop being a guess. */
export function passwordRuns(password: string): PasswordRun[] {
  const runs: PasswordRun[] = [];
  for (const ch of password) {
    const kind = /\d/.test(ch) ? "digit" : /\p{L}/u.test(ch) ? "letter" : "symbol";
    const last = runs[runs.length - 1];
    if (last && last.kind === kind) last.text += ch;
    else runs.push({ kind, text: ch });
  }
  return runs;
}
