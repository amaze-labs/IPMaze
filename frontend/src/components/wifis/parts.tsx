import { KeyRound, Lock, LockOpen } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Chip, type ChipTone } from "@/components/common/Chip";
import { bandNumber, parseBands, passwordRuns, securityGroup, type SecurityGroup } from "@/lib/wifi";
import { cn } from "@/lib/utils";

/* Pieces shared by the Wi-Fi cards, the join sheet and the Wi-Fi detail. */

// Security is described, not judged: the colour follows the scheme's
// strength, there is no warning attached to it.
const SECURITY_TONE: Record<SecurityGroup, ChipTone> = {
  enterprise: "success",
  wpa3: "success",
  wpa2: "neutral",
  legacy: "warning",
  open: "danger",
};

export function SecurityChip({ security, className }: { security: string | null | undefined; className?: string }) {
  const { t } = useTranslation("wifis");
  const group = securityGroup(security);
  // Enterprise: a key per person rather than one shared lock.
  const Icon = group === "open" ? LockOpen : group === "enterprise" ? KeyRound : Lock;
  return (
    <Chip mono uppercase tone={SECURITY_TONE[group]} className={className}>
      <Icon size={10} aria-hidden />
      {security || t("security.openChip")}
    </Chip>
  );
}

export function BandChips({ band }: { band: string | null | undefined }) {
  return (
    <>
      {parseBands(band).map((b) => (
        <Chip key={b} mono tone="muted">
          {bandNumber(b)} GHz
        </Chip>
      ))}
    </>
  );
}

/** A password with its digits in cyan and its symbols in pink, so it can
 *  be read aloud without "is that an l or a 1?". */
export function PasswordText({ password, className }: { password: string; className?: string }) {
  return (
    <span className={cn("font-mono", className)}>
      {passwordRuns(password).map((r, i) => (
        <span
          key={i}
          className={r.kind === "digit" ? "text-cyan-700 dark:text-cyan-300" : r.kind === "symbol" ? "text-fuchsia-700 dark:text-fuchsia-300" : undefined}
        >
          {r.text}
        </span>
      ))}
    </span>
  );
}

/** Masked password: a fixed width, so it does not give away the length. */
export const PASSWORD_MASK = "•".repeat(12);
