import { isCloudKind } from "@/lib/cloud";
import { Trans, useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { ArrowRight, Wifi } from "lucide-react";

import type { ApplianceOverview } from "@/api/schemas";
import { FrontPanel } from "@/components/appliances/FrontPanel";
import { ApplianceKindIcon, KindChip, SyncedChip } from "@/components/appliances/parts";
import { Chip } from "@/components/common/Chip";
import { card } from "@/components/common/Section";
import { airUplink, applianceIp, broadcasts, peerLabel, portsInUse, uplinkPort, peerHidden } from "@/lib/appliances";
import { isIntrinsicUplink } from "@/lib/ports";
import { nodesHidden } from "@/lib/hostTree";
import { HiddenEnd } from "@/components/common/HiddenEnd";

/** One appliance: what it is, where it is managed, its front panel and what it
 *  is uplinked to. An AP, or a router with one (#630), says what it broadcasts. An AP
 *  draws its panel only when it has ports besides its own uplink (#609): the
 *  footer names that one. */
export function ApplianceCard({ a }: { a: ApplianceOverview }) {
  const { t } = useTranslation(["appliances", "common"]);
  const used = portsInUse(a);
  const up = uplinkPort(a);
  const air = airUplink(a);
  // Something a provider runs (#717): no port, placement or management address.
  const cloud = isCloudKind(a.kind);
  const held = a.kind === "vnet" ? (a.ranges ?? []) : a.public_addresses.map((r) => r.address);
  const isAp = a.kind === "ap";
  const ip = applianceIp(a);
  // Its other addresses (#624), all of them on hover.
  const more = a.addresses.slice(a.management_ip ? 0 : 1);
  // A virtual one (#584) has no panel: it says where it runs.
  const node = a.parents.find((h) => h.id === a.parent_host_id);
  const hasPanel = !a.virtual && (!isAp || a.ports.some((p) => !isIntrinsicUplink(p, a.kind)));
  return (
    <Link
      to={`/appliances/${a.id}`}
      className={`${card} flex min-w-0 flex-col gap-3 p-4 transition-colors hover:border-foreground/[0.16] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60`}
    >
      <div className="flex min-w-0 items-center gap-2">
        <ApplianceKindIcon kind={a.kind} />
        <span className="truncate font-mono text-base font-semibold">{a.name}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {a.external_source && <SyncedChip source={a.external_source} />}
          <KindChip kind={a.kind} />
          {a.integrated_ap && <KindChip kind="ap" />}
          {a.virtual && !cloud && <Chip>{t("virtual.chip")}</Chip>}
        </span>
      </div>
      {cloud ? (
        <p className="-mt-1.5 truncate font-mono text-[12.5px] text-appliance-fg" title={held.join(", ")}>
          {held.join(", ")}
        </p>
      ) : <p className="-mt-1.5 truncate text-[12.5px] text-default-400">
        {(a.model || !a.virtual) && `${a.model ?? "—"} · `}
        {ip ? (
          <>
            <span className="font-mono text-appliance-fg">{ip}</span>
            {more.length > 0 && (
              <span title={more.map((x) => x.ip).join(", ")}> · {t("card.moreAddresses", { count: more.length })}</span>
            )}
          </>
        ) : a.managed === false ? (
          t("card.unmanaged")
        ) : (
          t("card.noManagementIp")
        )}
      </p>}

      {broadcasts(a) && (
        <div className="flex flex-wrap gap-1.5">
          {a.wifis.map((w) => (
            <Chip key={w.id} mono>
              <Wifi size={10} aria-hidden />
              {w.name}
            </Chip>
          ))}
          {a.wifis.length === 0 && <span className="text-xs text-default-400">{t("card.broadcastsNothing")}</span>}
        </div>
      )}
      {hasPanel && <FrontPanel appliance={a} size="sm" />}
      {a.virtual && !cloud && (
        <p className="truncate text-xs text-default-400">
          {nodesHidden(a) && !node ? (
            <HiddenEnd />
          ) : a.parents.length === 0 ? (
            t("virtual.notRecorded")
          ) : (
            <>
              {t("virtual.runsOn")}{" "}
              <span className="font-mono text-default-600">{node ? node.hostname : a.parents.map((h) => h.hostname).join(", ")}</span>
              {!node && ` · ${t("virtual.currentUnknown")}`}
            </>
          )}
        </p>
      )}

      {/* One line, always (#197): the far end's name gives way, truncated,
          with the whole name on hover. */}
      {!cloud && <div className="mt-auto flex min-w-0 items-center gap-x-2.5 border-t border-foreground/[0.06] pt-2.5 text-xs text-default-400">
        {a.virtual ? (
          <span>
            {a.ports.length} {t("virtual.count", { count: a.ports.length })}
          </span>
        ) : isAp ? (
          <span className="truncate" title={air ? t("card.uplinkToAir", { peer: air.name }) : up?.peer ? t("card.uplinkTo", { peer: peerLabel(up.peer) }) : undefined}>
            {air ? (
              <Trans
                t={t}
                i18nKey="card.uplinkToAirMarkup"
                values={{ peer: air.name }}
                components={{ mono: <span className="font-mono text-default-600" />, air: <Wifi size={11} aria-hidden className="mx-0.5 inline align-[-1px]" /> }}
              />
            ) : up?.peer ? (
              <Trans
                t={t}
                i18nKey="card.uplinkToMarkup"
                values={{ peer: peerLabel(up.peer) }}
                components={{ mono: <span className="font-mono text-default-600" /> }}
              />
            ) : (
              t(a.ports.some(peerHidden) ? "common:cantSee" : "card.uplinkNotConnected")
            )}
          </span>
        ) : (
          <>
            <span className="shrink-0 whitespace-nowrap">
              <Trans
                t={t}
                i18nKey="card.portsInUse"
                values={{ used, total: a.ports.length }}
                components={{ mono: <span className="font-mono tabular-nums text-default-600" /> }}
              />
            </span>
            {a.ports.length > 0 && (
              <span aria-hidden className="h-1 w-14 shrink-0 overflow-hidden rounded-full bg-foreground/[0.06]">
                <span className="block h-full bg-success" style={{ width: `${Math.round((used / a.ports.length) * 100)}%` }} />
              </span>
            )}
            {up?.peer?.kind === "appliance" && (
              <span className="ml-auto inline-flex min-w-0 items-center gap-1 font-mono text-default-600" title={up.peer.appliance_name ?? undefined}>
                <ArrowRight size={12} aria-hidden className="shrink-0 text-default-400" />
                <span className="truncate">{up.peer.appliance_name}</span>
              </span>
            )}
          </>
        )}
      </div>}
    </Link>
  );
}
