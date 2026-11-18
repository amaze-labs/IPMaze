// Live client-side mirror of the backend NIST SP 800-63B Rev 4 policy.
// Length-only by design — no composition checks (NIST forbids them).
import { useQuery } from "@tanstack/react-query";

import { getPasswordPolicy, type PasswordPolicy } from "@/api/endpoints/auth";
import i18n from "@/i18n";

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
      label: i18n.t("auth:policy.minLength", { count: p.min_length }),
      ok: pw.length >= p.min_length,
    });
  }
  return checks;
}

export function allOk(checks: PolicyCheck[]): boolean {
  return checks.every((c) => c.ok);
}

/** The backend's policy checked live against `password`, for every
 *  new-password form. While the policy is in flight nothing is gated: the
 *  backend is the authority, a slow probe never blocks the user. */
export function usePasswordPolicy(password: string, enabled = true) {
  const { data: policy } = useQuery({
    queryKey: ["password-policy"],
    queryFn: getPasswordPolicy,
    enabled,
    staleTime: 5 * 60 * 1000,
  });
  const checks = policy ? checkPassword(password, policy) : [];
  return {
    policy,
    checks,
    satisfied: !policy || allOk(checks),
    breachCheck: !!policy?.breach_check_enabled,
  };
}
