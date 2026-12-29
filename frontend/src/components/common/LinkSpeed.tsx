import { useTranslation } from "react-i18next";

import type { PortSpeed } from "@/api/schemas";
import { cn } from "@/lib/utils";

type Speed = PortSpeed | null | undefined;

/** The speed to expect from a cable (#726): the backend's `link_speed`, "—"
 *  while an end has none recorded, and which end holds it back when they
 *  differ. `own` is the end on screen, `far` the other one. `cell`: under a
 *  column that already says "Expected speed", the value alone. */
export function LinkSpeed({
  speed,
  own,
  far,
  cell,
  className,
}: {
  speed: Speed;
  own: Speed;
  far: Speed;
  cell?: boolean;
  className?: string;
}) {
  const { t } = useTranslation("common");
  const limit = speed && own !== far ? t(speed === own ? "linkSpeed.thisEnd" : "linkSpeed.otherEnd") : null;
  const title = t("linkSpeed.hint", { own: own ?? "—", far: far ?? "—" });
  if (cell) {
    return (
      <span className={cn("flex flex-col", className)} title={title}>
        <span className={cn("font-mono tabular-nums", speed ? "text-foreground" : "text-default-400")}>{speed ?? "—"}</span>
        {limit && <span className="font-sans text-xs text-default-500">{limit}</span>}
      </span>
    );
  }
  return (
    <span className={cn("font-sans text-default-500", className)} title={title}>
      {t("linkSpeed.expected", { speed: speed ?? "—" })}
      {limit && ` · ${limit}`}
    </span>
  );
}
