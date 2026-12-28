import { SlidersHorizontal } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { TokenLimits } from "@/api/schemas";
import { LimitsSummary } from "@/components/tokens/summary";
import { useTokenLimits } from "@/components/tokens/TokenWindow";
import { Button } from "@/components/ui/Button";
import { forReader } from "@/lib/tokenLimits";

/** What a limited token may do, under its name. */
export function TokenReach({ limits, readOnly }: { limits: TokenLimits; readOnly: boolean }) {
  const { data } = useTokenLimits();
  if (!data) return null;
  return (
    <p className="mt-0.5 text-[11px] text-default-500">
      <LimitsSummary catalogue={readOnly ? forReader(data) : data} choice={limits} short />
    </p>
  );
}

/** Opens the window on a token: worded like "Make read-only", its glyph alone
 *  on a phone. */
export function LimitButton({ token, onPress }: { token: { name: string; limits?: TokenLimits | null }; onPress: () => void }) {
  const { t } = useTranslation("tokenLimits");
  return (
    <Button
      size="sm"
      variant="ghost"
      className="min-w-0 gap-1.5 px-2 font-medium"
      aria-label={t(token.limits ? "list.editToken" : "list.limitToken", { name: token.name })}
      onPress={onPress}
    >
      <SlidersHorizontal size={14} className="shrink-0" />
      <span className="hidden sm:inline">{t(token.limits ? "list.edit" : "list.limit")}</span>
    </Button>
  );
}
