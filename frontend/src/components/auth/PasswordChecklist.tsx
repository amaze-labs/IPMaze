import { Check, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { PolicyCheck } from "@/auth/passwordPolicy";

interface PasswordChecklistProps {
  /** The rows to show, in order — the policy's checks, plus any extra the
   *  caller adds (Settings appends "Passwords match"). */
  checks: PolicyCheck[];
  /** Show the note that the backend also runs a breach check on submit. */
  breachCheck?: boolean;
  /** `2` lays the rows out in two columns from `sm` up (Settings). */
  columns?: 1 | 2;
}

/** The live password-requirements list under a new-password field, shared
 *  by registration, password reset and Settings. A fragment, not a box: the
 *  list and the note stay direct children of the caller's form, so its
 *  `space-y-*` spaces them as before. */
export function PasswordChecklist({
  checks,
  breachCheck = false,
  columns = 1,
}: PasswordChecklistProps) {
  const { t } = useTranslation("auth");
  const pad = columns === 1 ? " pl-1" : "";
  return (
    <>
      {checks.length > 0 && (
        <ul
          className={
            columns === 2
              ? "mt-2 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-0.5"
              : "mt-2 space-y-1 pl-1"
          }
          aria-label={t("password.requirements")}
        >
          {checks.map((c) => (
            <li
              key={c.label}
              className={`flex items-center gap-1.5 text-[11px] transition-colors ${
                c.ok ? "text-success" : "text-default-500"
              }`}
            >
              {c.ok ? (
                <Check size={12} strokeWidth={2.5} />
              ) : (
                <X size={12} strokeWidth={2.5} />
              )}
              <span>{c.label}</span>
            </li>
          ))}
        </ul>
      )}
      {breachCheck && (
        <p className={`text-[10px] text-default-500 mt-1.5${pad}`}>
          {t("password.breachNote")}
        </p>
      )}
    </>
  );
}
