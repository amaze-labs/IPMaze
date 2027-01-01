import type { ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { CornerDownRight } from "lucide-react";

import type { HostOverview } from "@/api/schemas";
import { useHostHref } from "@/components/hosts/parts/HostBits";
import { locale } from "@/i18n";
import { hostConnections, isUnconnected, type HostConnection, type Inside, endHidden } from "@/lib/hostConnections";
import { useVmBridges } from "@/lib/useVmBridges";
import { cn } from "@/lib/utils";
import { HiddenEnd } from "@/components/common/HiddenEnd";

// The front panel's legend (FrontPanel.tsx): a cable to an appliance orange,
// to a host green, a bond cyan. The air is in none, so it stays neutral.
const TONE = {
  appliance: { text: "text-appliance-fg", line: "border-appliance" },
  host: { text: "text-success-fg", line: "border-success" },
  wifi: { text: "text-foreground", line: "border-default-400" },
  bond: { text: "text-lag-fg", line: "border-lag" },
} as const;

/** The line between the two ends: straight across, down on a phone. */
function Wire({ wire, far, label }: HostConnection) {
  const tone = wire === "bond" ? TONE.bond : TONE[far.kind];
  const line = cn(
    "shrink-0 self-stretch @md:self-auto @md:min-w-4 @md:flex-1",
    tone.line,
    wire === "bond"
      ? "w-1.5 border-x-2 @md:h-1.5 @md:w-auto @md:border-x-0 @md:border-y-2"
      : "border-l-2 @md:border-l-0 @md:border-t-2",
    wire === "bridge" && "border-dashed",
    wire === "wifi" && "border-dotted"
  );
  return (
    <div className="flex min-h-7 items-center gap-2 py-0.5 pl-3 @md:min-h-0 @md:gap-1.5 @md:p-0">
      <span aria-hidden className={line} />
      {label && (
        <>
          <span className={cn("whitespace-nowrap font-mono text-[11px] tabular-nums", tone.text)}>{label}</span>
          <span aria-hidden className={cn(line, "hidden @md:block")} />
        </>
      )}
    </div>
  );
}

function End({ name, detail, inside = [], className }: { name: ReactNode; detail: string; inside?: Inside[]; className?: string }) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 font-mono @md:flex-col @md:items-start @md:justify-center @md:px-3 @md:py-2",
        className
      )}
    >
      <span className="min-w-0 max-w-full break-words text-xs font-semibold">{name}</span>
      {detail && <span className="min-w-0 max-w-full break-words text-[11px] text-default-500">{detail}</span>}
      {inside.length > 0 && (
        <ul className="mt-1 w-full space-y-0.5 text-[11px]">
          {inside.map((i) => (
            <li key={i.id} className="flex min-w-0 items-baseline gap-1.5" style={{ paddingLeft: `${i.depth}rem` }}>
              <CornerDownRight size={11} aria-hidden className="shrink-0 self-center text-default-400" />
              <span className={cn("min-w-0 break-words", !i.named && "italic text-default-500")}>{i.name}</span>
              {i.address && <span className="min-w-0 break-words text-default-500">{i.address}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * What a host is connected to (#726), one row per connection with its wire
 * straight across, so nothing crosses, and under each interface what sits on
 * it inside the host (its bridges, their VLANs): the host page's section and the edit
 * form's preview. On a narrow pane each row turns vertical. `links`: the
 * names open their pages (not from a form, which would lose what was typed).
 */
export function HostConnections({ row, links }: { row: HostOverview; links?: boolean }) {
  const { t } = useTranslation("hosts");
  const hostHref = useHostHref();
  const vmBridges = useVmBridges(links ? undefined : { row });
  const connections = hostConnections(row);
  const unconnected = row.interfaces.filter((i) => isUnconnected(i, vmBridges)).map((i) => i.label);

  const cantSee = row.interfaces.filter(endHidden).map((i) => i.label);
  const hiddenEnds = cantSee.length > 0 && (
    <p className="mt-3 flex flex-wrap items-center gap-x-1.5 text-xs text-default-500">
      <span className="break-words font-mono">{new Intl.ListFormat(locale(), { type: "conjunction" }).format(cantSee)}</span>
      →<HiddenEnd />
    </p>
  );

  if (connections.length === 0) return hiddenEnds || <p className="text-[13px] text-default-400">{t("connections.empty")}</p>;

  const hrefOf = ({ kind, id }: HostConnection["far"]) =>
    !links || !id ? null : kind === "host" ? hostHref(id) : `/${kind === "wifi" ? "wifis" : "appliances"}/${id}`;

  return (
    <div className="@container">
      <div className="max-w-[880px]">
        <div className="hidden grid-cols-[minmax(0,5fr)_minmax(8.25rem,3fr)_minmax(0,5fr)] @md:grid">
          <div className="flex items-baseline justify-between gap-3 rounded-t-xl border border-foreground/[0.12] px-3 py-2">
            <span className="min-w-0 break-words font-mono text-[13px] font-semibold">{row.hostname}</span>
            <span className="text-[11px] text-default-500">{t(`bits.kindWord.${row.kind}`)}</span>
          </div>
        </div>
        <ul>
          {connections.map((c, n) => {
            const href = hrefOf(c.far);
            return (
              <li
                key={c.key}
                className="flex flex-col border-foreground/[0.06] py-2.5 not-last:border-b @md:grid @md:grid-cols-[minmax(0,5fr)_minmax(8.25rem,3fr)_minmax(0,5fr)] @md:items-stretch @md:py-0 @md:not-last:border-b-0"
              >
                <End
                  name={<span className={cn(!c.named && "font-normal italic text-default-500", c.wire === "bond" && "text-lag-fg")}>{c.name}</span>}
                  detail={c.detail}
                  inside={c.inside}
                  className={cn("border-foreground/[0.12] @md:border-x", n === connections.length - 1 && "@md:rounded-b-xl @md:border-b")}
                />
                <Wire {...c} />
                <End
                  name={
                    href ? (
                      <Link to={href} className={cn("underline-offset-2 hover:underline", TONE[c.far.kind].text)}>
                        {c.far.name}
                      </Link>
                    ) : (
                      <span className={TONE[c.far.kind].text}>{c.far.name}</span>
                    )
                  }
                  detail={c.far.detail}
                  className="border-foreground/[0.12] @md:my-1 @md:rounded-xl @md:border"
                />
              </li>
            );
          })}
        </ul>
        {hiddenEnds}
        {unconnected.length > 0 && (
          <p className="mt-3 text-xs text-default-500">
            <Trans
              t={t}
              i18nKey="connections.notConnected"
              values={{ names: new Intl.ListFormat(locale(), { type: "conjunction" }).format(unconnected) }}
              components={{ mono: <span className="break-words font-mono" /> }}
            />
          </p>
        )}
      </div>
    </div>
  );
}
