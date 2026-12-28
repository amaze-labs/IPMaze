import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Segmented } from "@/components/common/Segmented";
import { allowed, commonLevel, hasArea, type Choice, type Level, type Property } from "@/lib/tokenLimits";

/** Shown | Alias | Hidden for a group of properties, or for one. Alias is
 *  there only where a name is, and a level the token can't go back to is off. */
export function LevelSwitch({
  label,
  props,
  choice,
  ceiling,
  onChange,
}: {
  label: string;
  props: Property[];
  choice: Choice;
  ceiling: Choice;
  onChange: (level: Level) => void;
}) {
  const { t } = useTranslation("tokenLimits");
  const on = props.filter((p) => hasArea(choice, p.area));
  const level = commonLevel(choice, props);
  if (level === null) return <span className="shrink-0 text-xs text-default-400">{t("levels.none")}</span>;
  const levels: Level[] = on.some((p) => p.alias) ? ["show", "alias", "hide"] : ["show", "hide"];
  return (
    <div className="flex shrink-0 items-center gap-2">
      {level === "mixed" && <span className="text-[11px] text-default-500">{t("levels.mixed")}</span>}
      <Segmented
        size="sm"
        label={label}
        value={level === "mixed" ? null : level}
        onChange={onChange}
        options={levels.map((l) => ({
          id: l,
          label: t(`levels.${l}`),
          isDisabled: !on.some((p) => allowed(ceiling, p, l)),
        }))}
      />
    </div>
  );
}

const SQUARE: Record<Level, string> = {
  show: "bg-primary",
  alias: "border border-dashed border-primary bg-primary/15",
  hide: "border border-foreground/15",
};

/** One property on the map. */
export const Square = ({ level }: { level: Level }) => (
  <span aria-hidden className={`inline-block size-2.5 shrink-0 rounded-[3px] ${SQUARE[level]}`} />
);

/** A value the token gets as an alias. */
export const AliasValue = ({ children }: { children: ReactNode }) => (
  <span className="min-w-0 truncate rounded-md border border-dashed border-primary/50 bg-primary/10 px-1.5 font-mono text-[11px] text-foreground">
    {children}
  </span>
);
