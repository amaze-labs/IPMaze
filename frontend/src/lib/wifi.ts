/* Small Wi-Fi rules shared by the cards, the join sheet and the detail. */

import { isEnterpriseSecurity } from "@/api/schemas";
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

/** Security as the cards group it. `null` security means an open network,
 *  a missing password does not (see `passwordMissing`); an
 *  Enterprise one (802.1X) is its own group, whatever its WPA version. */
export type SecurityGroup = "enterprise" | "wpa3" | "wpa2" | "legacy" | "open";

export function securityGroup(security: string | null | undefined): SecurityGroup {
  if (!security) return "open";
  if (isEnterpriseSecurity(security)) return "enterprise";
  if (security.includes("WPA3")) return "wpa3";
  if (security === "WPA2") return "wpa2";
  return "legacy";
}

export const SECURITY_GROUPS: { id: SecurityGroup; label: () => string }[] = [
  { id: "enterprise", label: () => i18n.t("wifis:security.enterprise") },
  { id: "wpa3", label: () => "WPA3" },
  { id: "wpa2", label: () => "WPA2" },
  { id: "legacy", label: () => "WEP/WPA" },
  { id: "open", label: () => i18n.t("wifis:security.open") },
];

/** Strongest first, for the Security sort. */
export const SECURITY_RANK: Record<SecurityGroup, number> = { enterprise: 0, wpa3: 1, wpa2: 2, legacy: 3, open: 4 };

/** Whether a phone can join from what we store: an Enterprise network
 *  needs each user's own credentials, which the `WIFI:` QR code can't carry
 *  in a way phones read reliably — so it gets no QR and no poster. */
export const canJoinByQr = (security: string | null | undefined): boolean => !isEnterpriseSecurity(security);

/** The network has a shared password and it isn't recorded here (#706). A
 *  sealed one (#351) is recorded, only locked. Nothing to join with is
 *  offered then: a QR code without it would call the network open. One this
 *  access isn't shown (#742, `hidden`) isn't said to be missing either. */
export const passwordMissing = (w: { security?: string | null; password?: string | null; sealed: boolean; hidden?: boolean }): boolean =>
  !!w.security && !isEnterpriseSecurity(w.security) && !w.password && !w.sealed && !w.hidden;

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
