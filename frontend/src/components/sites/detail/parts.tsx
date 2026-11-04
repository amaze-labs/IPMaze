import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { useTranslation } from "react-i18next";

/* Shared pieces of the site detail's sections (their box is `common/Section`). */

/** "Open in Networks →" and friends: a ghost link into a scoped page. */
export function OpenInLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="inline-flex items-center gap-1 rounded-lg px-1.5 py-1 font-medium text-foreground transition-colors hover:bg-foreground/[0.05]">
      {children}
      <ArrowRight size={12} aria-hidden />
    </Link>
  );
}

/** A read that failed, said where its section would be, with a Retry. */
export function RetryNote({ children, error, onRetry, className }: {
  children: ReactNode; error: unknown; onRetry: () => void; className?: string;
}) {
  const { t } = useTranslation("common");
  return (
    <p className={className ?? "mb-[18px] rounded-2xl border border-danger/30 bg-danger/[0.06] px-4 py-2.5 text-xs text-default-500"}>
      {children}: {error instanceof Error ? error.message : String(error)}{" "}
      <button type="button" onClick={onRetry} className="font-medium text-link hover:underline underline-offset-2">
        {t("actions.retry")}
      </button>
    </p>
  );
}
