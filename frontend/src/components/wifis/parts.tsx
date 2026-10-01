import { Lock, LockOpen } from "lucide-react";

import { bandNumber, parseBands, passwordRuns, securityGroup, type SecurityGroup } from "@/lib/wifi";
import { cn } from "@/lib/utils";

/* Pieces shared by the Wi-Fi cards, the join sheet and the Wi-Fi detail. */

const CHIP =
  "inline-flex h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 font-mono text-[10.5px] font-medium";

// Security is described, not judged: the colour follows the scheme's
// strength, there is no warning attached to it.
const SECURITY_TONE: Record<SecurityGroup, string> = {
  wpa3: "border-success/35 bg-success/[0.08] text-success",
  wpa2: "border-foreground/[0.14] bg-foreground/[0.03] text-default-500",
  legacy: "border-warning/40 bg-warning/[0.08] text-warning",
  open: "border-danger/40 bg-danger/[0.07] text-danger",
};

export function SecurityChip({ security, className }: { security: string | null | undefined; className?: string }) {
  const group = securityGroup(security);
  const Icon = group === "open" ? LockOpen : Lock;
  return (
    <span className={cn(CHIP, "uppercase tracking-wide", SECURITY_TONE[group], className)}>
      <Icon size={10} aria-hidden />
      {security || "open"}
    </span>
  );
}

export function BandChips({ band }: { band: string | null | undefined }) {
  return (
    <>
      {parseBands(band).map((b) => (
        <span key={b} className={cn(CHIP, "border-foreground/[0.08] text-default-400")}>
          {bandNumber(b)} GHz
        </span>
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
          className={r.kind === "digit" ? "text-cyan-300" : r.kind === "symbol" ? "text-fuchsia-300" : undefined}
        >
          {r.text}
        </span>
      ))}
    </span>
  );
}

/** Masked password: a fixed width, so it does not give away the length. */
export const PASSWORD_MASK = "•".repeat(12);
