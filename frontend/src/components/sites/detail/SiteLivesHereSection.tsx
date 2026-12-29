import { useMemo, type ReactNode } from "react";
import { useSubnetPlace } from "@/lib/useSubnetLabel";
import { KIND_ICON } from "@/components/appliances/parts";
import { Link } from "react-router-dom";
import { Layers, Router, Server } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import { BOX_APPLIANCE_KINDS, type Network, type NetworkAppliance, type SiteOverview } from "@/api/schemas";
import { isCloudKind } from "@/lib/cloud";
import { ClusterChip } from "@/components/common/ClusterChip";
import { CopyableValue } from "@/components/common/CopyableValue";
import { OpenInLink } from "./parts";
import { applianceIp } from "@/lib/appliances";
import { cn } from "@/lib/utils";
import { locale } from "@/i18n";
import { eyebrow, Section } from "@/components/common/Section";

export interface SiteLivesHereSectionProps {
  siteId: string;
  /** The site's overview row: host / VM counts, clusters, appliance counts. */
  overview: SiteOverview;
  /** Every appliance in scope (`["appliances"]`); filtered to the site here. */
  appliances: NetworkAppliance[];
  /** Every network in scope, to name an appliance's management network. */
  networks?: Network[];
  /** Some overlay exists (`["overlays"]`): only then does the tooltip say
   *  overlay interfaces don't count (#190). */
  hasOverlays?: boolean;
}

type BoxKind = (typeof BOX_APPLIANCE_KINDS)[number];
const KIND_ORDER = BOX_APPLIANCE_KINDS;


/** A count, and what it is made of; a zero says nothing more ("0", not
 *  "0 · none"). */
function Stat({ label, icon, value, sub, className }: {
  label: string; icon: ReactNode; value: number; sub: ReactNode; className?: string;
}) {
  return (
    <div className={cn("min-w-0 border-foreground/[0.06] @3xl:pr-[18px]", className)}>
      <div className={`flex items-center gap-1.5 ${eyebrow}`}>
        {icon}
        {label}
      </div>
      <div className="mt-0.5 font-mono text-xl font-medium tabular-nums">{value}</div>
      {value > 0 && <div className="truncate text-[11.5px] text-default-400">{sub}</div>}
    </div>
  );
}

/** A group inside the section: its eyebrow, then a link and the plain count
 *  on the right, as on the section's own heading. */
function SubHeader({ label, count, right }: { label: string; count: number; right?: ReactNode }) {
  return (
    <div className="mt-3 flex items-center gap-2 border-t border-foreground/[0.06] pb-1 pt-3">
      <h3 className={eyebrow}>{label}</h3>
      <span className="ml-auto flex items-center gap-3 text-xs text-default-400">
        {right}
        <span className="font-mono tabular-nums">{count}</span>
      </span>
    </div>
  );
}

const LROW =
  "grid grid-cols-1 items-center gap-x-3 gap-y-0.5 border-t border-foreground/[0.06] py-2 text-[12.5px] first-of-type:border-t-0 @3xl:grid-cols-[minmax(10rem,14rem)_minmax(0,1fr)]";

/**
 * §3.3 item 4: what is at this site. Counts come from the overview (the
 * single derived-site rule, guests derived from placement — never
 * recomputed here); the appliance list from `["appliances"]`. Omitted when
 * nothing lives at the site.
 */
export function SiteLivesHereSection({
  siteId,
  overview,
  appliances,
  networks = [],
  hasOverlays = false,
}: SiteLivesHereSectionProps) {
  const { t } = useTranslation(["sites", "common", "appliances"]);
  const subnetPlace = useSubnetPlace();
  const here = useMemo(
    () =>
      appliances
        // What the provider runs has its own section (#717).
        .filter((a) => a.site_id === siteId && !isCloudKind(a.kind))
        .sort(
          (a, b) =>
            KIND_ORDER.indexOf(a.kind as BoxKind) - KIND_ORDER.indexOf(b.kind as BoxKind) ||
            a.name.localeCompare(b.name, locale(), { numeric: true, sensitivity: "base" })
        ),
    [appliances, siteId]
  );
  const netById = useMemo(() => new Map(networks.map((n) => [n.id, n])), [networks]);

  const a = overview.appliances;
  const applianceTotal = a.router + a.switch + a.ap;
  const { clusters } = overview;
  if (overview.hosts === 0 && clusters.length === 0 && applianceTotal === 0 && here.length === 0) return null;

  const byKind = KIND_ORDER.filter((k) => a[k] > 0).map((k) => t(`livesHere.kindCount.${k}`, { count: a[k] }));

  return (
    <Section
      title={t("livesHere.title")}
      className="@container mb-[18px]"
      right={
        <span className="flex items-center gap-3">
          <span className="max-sm:hidden" title={hasOverlays ? t("livesHere.derivedTitleOverlays") : t("livesHere.derivedTitle")}>
            {t("livesHere.derived")}
          </span>
          <OpenInLink to={`/hosts?site=${siteId}`}>{t("livesHere.openHosts")}</OpenInLink>
        </span>
      }
    >
      <div className="grid grid-cols-2 gap-x-4 gap-y-3 @3xl:grid-cols-3 @3xl:gap-x-0">
        <Stat
          label={t("common:entities.hosts")}
          icon={<Server size={12} />}
          value={overview.hosts}
          sub={t("livesHere.hostsSub", {
            physical: overview.physical,
            vms: t("common:counts.vms", { count: overview.virtual }),
          })}
        />
        <Stat
          label={t("common:entities.clusters")}
          icon={<Layers size={12} />}
          value={clusters.length}
          sub={clusters.map((c) => c.name).join(" · ")}
          className="@3xl:border-l @3xl:pl-[18px]"
        />
        <Stat
          label={t("common:entities.appliances")}
          icon={<Router size={12} />}
          value={applianceTotal}
          sub={byKind.join(" · ")}
          className="col-span-2 border-t pt-3 @3xl:col-span-1 @3xl:border-l @3xl:border-t-0 @3xl:pl-[18px] @3xl:pt-0"
        />
      </div>

      {clusters.length > 0 && (
        <>
          <SubHeader label={t("common:entities.clusters")} count={clusters.length} />
          <div>
            {clusters.map((c) => (
              <div key={c.id} className={LROW}>
                <Link to={`/clusters/${c.id}`} className="w-fit rounded-full transition-opacity hover:opacity-80">
                  <ClusterChip cluster={c} />
                </Link>
                <span className="min-w-0 text-default-400 @3xl:truncate">
                  <span className="font-medium text-default-500">{t("livesHere.membersHere", { count: c.hosts })}</span>
                  {c.guests > 0 && (
                    <>
                      {" · "}
                      {t("livesHere.guests", { count: c.guests })}{" "}
                      <span title={t("livesHere.guestsTitle")}>{t("livesHere.placedOnNodes")}</span>
                    </>
                  )}
                </span>
                <span className="col-start-2 row-start-1 @3xl:col-start-auto @3xl:row-start-auto">
                  <OpenInLink to={`/clusters/${c.id}`}>{t("livesHere.openCluster")}</OpenInLink>
                </span>
              </div>
            ))}
          </div>
        </>
      )}

      <SubHeader
        label={t("common:entities.appliances")}
        count={here.length}
        right={here.length > 0 ? <OpenInLink to={`/appliances?site=${siteId}`}>{t("livesHere.openAppliances")}</OpenInLink> : undefined}
      />
      {here.length === 0 ? (
        <p className="pt-1 text-xs text-default-400">{t("livesHere.noAppliances")}</p>
      ) : (
        <div>
          {here.map((app) => {
            const Icon = KIND_ICON[app.kind];
            // the address it is reached at: the management one, else the first
            // of its others (#624), which are counted after it
            const ip = applianceIp(app);
            const netId = app.management_ip ? app.management_network_id : app.addresses[0]?.network_id;
            const net = netId ? netById.get(netId) : undefined;
            const more = app.addresses.slice(app.management_ip ? 0 : 1);
            return (
              <div key={app.id} className={LROW}>
                <span className="flex min-w-0 items-center gap-2">
                  <Icon size={14} aria-hidden className="shrink-0 text-appliance" />
                  <span className="truncate font-mono font-medium">{app.name}</span>
                </span>
                <span className="min-w-0 text-default-400 @3xl:truncate">
                  <span className="font-medium text-default-500">{t(`livesHere.kind.${app.kind as BoxKind}`)}</span>
                  {app.model && <> · {app.model}</>}
                  {ip ? (
                    // The address copies itself, glyph after it (#205).
                    <Trans
                      t={t}
                      i18nKey={app.management_ip ? (net ? "livesHere.mgmtOn" : "livesHere.mgmt") : "livesHere.ipOn"}
                      values={{ ip, subnet: net && [net.subnet, subnetPlace(net, true)].filter(Boolean).join(" · ") }}
                      components={{
                        ip: (
                          <CopyableValue
                            value={ip}
                            kind={app.management_ip ? t("copyKinds.managementIp") : "IP"}
                            className="font-mono tabular-nums align-bottom"
                          />
                        ),
                        net: (
                          <Link
                            to={net ? `/networks/${net.id}` : "#"}
                            className="font-mono tabular-nums text-link hover:underline underline-offset-2"
                          />
                        ),
                      }}
                    />
                  ) : (
                    t("livesHere.noMgmt")
                  )}
                  {more.length > 0 && (
                    <span title={more.map((x) => x.ip).join(", ")}> · {t("appliances:card.moreAddresses", { count: more.length })}</span>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </Section>
  );
}
