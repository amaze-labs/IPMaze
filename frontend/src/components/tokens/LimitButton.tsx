import { SlidersHorizontal } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { TokenLimits } from "@/api/schemas";
import { useTokenLimits } from "@/components/tokens/TokenWindow";
import { Button } from "@/components/ui/Button";
import { countShown, propertiesOf } from "@/lib/tokenLimits";

/** "Reads 81 of 133 properties", under a limited token's name. */
export function TokenReads({ limits }: { limits: TokenLimits }) {
  const { t } = useTranslation("tokenLimits");
  const { data } = useTokenLimits();
  if (!data) return null;
  const all = propertiesOf(data);
  return (
    <p className="mt-0.5 text-[11px] text-default-500">
      {t("list.reads", { shown: countShown(limits, all), total: all.length })}
    </p>
  );
}

/** Opens the window on a read token: worded like "Make read-only", its glyph
 *  alone on a phone. */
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
