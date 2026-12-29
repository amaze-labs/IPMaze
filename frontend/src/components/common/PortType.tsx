import { useTranslation } from "react-i18next";

import type { PortMedia, PortSpeed } from "@/api/schemas";
import { Chip } from "@/components/common/Chip";
import { LinkSpeed } from "@/components/common/LinkSpeed";
import { lowerSpeed, mediaFit, wireSpeed } from "@/lib/portMedia";
import { cn } from "@/lib/utils";

/** One end of a cable, as far as the plug goes (#726). */
export interface CableEnd {
  media?: PortMedia | null;
  speed?: PortSpeed | null;
}

/** A port's or an interface's type and speed: "[SFP+] 10G", a dashed "type
 *  not recorded" without one. `other`: of a type the cable's other end doesn't
 *  take. `dash`: "—" for a speed not recorded, where every row has one. */
export function PortTypeSpeed({ media, speed, other, dash, className }: CableEnd & { other?: boolean; dash?: boolean; className?: string }) {
  const { t } = useTranslation("common");
  return (
    <span className={cn("inline-flex items-center gap-2 whitespace-nowrap", className)}>
      {media ? (
        <Chip mono tone={other ? "warning" : "neutral"}>
          {media}
        </Chip>
      ) : (
        <Chip dashed tone="muted">
          {t("cable.typeNotRecorded")}
        </Chip>
      )}
      {(speed || dash) && (
        <span className={cn("font-mono text-xs tabular-nums", speed ? "text-default-600" : "text-default-400")}>{speed ?? "—"}</span>
      )}
    </span>
  );
}

function End({ media, speed }: CableEnd) {
  const { t } = useTranslation("common");
  return (
    <span className="whitespace-nowrap">
      {media ? <span className="font-semibold text-foreground">{media}</span> : <span className="font-sans italic text-default-500">{t("cable.typeNotRecorded")}</span>}
      {speed && <span className="text-default-500"> {speed}</span>}
    </span>
  );
}

/** Both ends of a cable on one line, `own` (the one on screen) first, and what
 *  to expect from it. `speed` is the read model's `link_speed`; left out (a
 *  cable not made yet) it is the lower of the two, and two types that don't
 *  take the same plug say so instead. */
export function CableEnds({ own, far, speed, className }: { own: CableEnd; far: CableEnd; speed?: PortSpeed | null; className?: string }) {
  const { t } = useTranslation("common");
  const planned = speed === undefined;
  const link = planned ? lowerSpeed(own.speed, far.speed) : speed;
  const label = wireSpeed(link, own.speed, far.speed);
  const wire = <span aria-hidden className="h-px min-w-3 flex-1 bg-foreground/25" />;
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <div className="flex items-center gap-2 font-mono text-xs tabular-nums">
        <End {...own} />
        {wire}
        {label && <span className="whitespace-nowrap font-semibold text-foreground">{label}</span>}
        {label && wire}
        <End {...far} />
      </div>
      {planned && mediaFit(own.media, far.media) === "other" ? (
        <p className="text-xs text-warning">{t("cable.differentTypes")}</p>
      ) : (
        <LinkSpeed speed={link} own={own.speed} far={far.speed} className="text-xs" />
      )}
    </div>
  );
}
