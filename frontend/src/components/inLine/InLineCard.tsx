import { Trans, useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { Zap } from "lucide-react";

import type { InLineOverview } from "@/api/schemas";
import { card } from "@/components/common/Section";
import { InLineKindChip, InLineKindIcon, PassEnds } from "@/components/inLine/parts";
import { PositionStrip } from "@/components/inLine/PositionStrip";
import { poweredNames } from "@/lib/inLine";
import { poeName } from "@/lib/poe";
import { uplinkKind } from "@/lib/uplinks";

/** Past these a thumbnail says nothing the count doesn't. */
const STRIP_MAX = 48;

/** One device: with several positions how many are in use, with one what it
 *  is in the middle of. */
export function InLineCard({ d }: { d: InLineOverview }) {
  const { t } = useTranslation("inLine");
  const many = d.positions > 1;
  const pass = d.passes[0];
  const powers = poweredNames(d);
  const about = [d.model, d.kind === "poe_injector" && d.poe_standard && t("card.gives", { standard: poeName(d.poe_standard) })].filter(Boolean).join(" · ");
  return (
    <Link
      to={`/in-line-devices/${d.id}`}
      className={`${card} flex min-w-0 flex-col gap-3 p-4 transition-colors hover:border-foreground/[0.16] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60`}
    >
      <div className="flex min-w-0 items-center gap-2">
        <InLineKindIcon kind={d.kind} />
        <span className="truncate font-mono text-base font-semibold">{d.name}</span>
        <span className="ml-auto flex shrink-0">
          <InLineKindChip kind={d.kind} />
        </span>
      </div>
      <p className="-mt-1.5 truncate text-[12.5px] text-default-400">{about || "—"}</p>
      {many
        ? d.positions <= STRIP_MAX && <PositionStrip device={d} size="sm" />
        : pass && (
            <div className="font-mono text-[12.5px]">
              <PassEnds pass={pass} />
            </div>
          )}
      <div className="mt-auto flex min-w-0 items-center gap-x-2.5 border-t border-foreground/[0.06] pt-2.5 text-xs text-default-400">
        {many ? (
          <>
            <span className="shrink-0 whitespace-nowrap">
              <Trans
                t={t}
                i18nKey="card.positionsInUse"
                values={{ used: d.used.length, total: d.positions }}
                components={{ mono: <span className="font-mono tabular-nums text-default-600" /> }}
              />
            </span>
            <span aria-hidden className="h-1 w-14 shrink-0 overflow-hidden rounded-full bg-foreground/[0.06]">
              <span className="block h-full bg-default-400" style={{ width: `${Math.round((d.used.length / d.positions) * 100)}%` }} />
            </span>
          </>
        ) : powers.length ? (
          <span className="flex min-w-0 items-center gap-1.5">
            <Zap size={12} aria-hidden fill="currentColor" className="shrink-0 text-warning" />
            <span className="truncate">
              <Trans t={t} i18nKey="card.powers" values={{ name: powers.join(", ") }} components={{ mono: <span className="font-mono text-default-600" /> }} />
            </span>
          </span>
        ) : pass?.uplink ? (
          <span className="truncate">
            <Trans t={t} i18nKey="card.onLine" values={{ line: uplinkKind(pass.uplink) }} components={{ b: <span className="text-default-600" /> }} />
          </span>
        ) : (
          t(pass ? "card.onCable" : d.used.length ? "card.inUse" : "card.nothing")
        )}
      </div>
    </Link>
  );
}
