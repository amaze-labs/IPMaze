// Live client-side mirror of the backend NIST SP 800-63B Rev 4 policy.
// Length-only by design — no composition checks (NIST forbids them).
import type { PasswordPolicy } from "@/api/endpoints/auth";

export interface PolicyCheck {
  label: string;
  ok: boolean;
}

export function checkPassword(
  pw: string,
  p: PasswordPolicy,
): PolicyCheck[] {
  if (!p.enabled) return [];
  const checks: PolicyCheck[] = [];
  if (p.min_length) {
    checks.push({
      label: `At least ${p.min_length} characters`,
      ok: pw.length >= p.min_length,
    });
  }
  return checks;
}

export function allOk(checks: PolicyCheck[]): boolean {
  return checks.every((c) => c.ok);
}
