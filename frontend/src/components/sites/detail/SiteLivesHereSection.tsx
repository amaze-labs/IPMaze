import { useMemo, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Check, Copy, Layers, Network as NetworkIcon, Router, Server, Wifi } from "lucide-react";

import type { ApplianceKind, Network, NetworkAppliance, SiteOverview } from "@/api/schemas";
import { ClusterChip } from "@/components/common/ClusterChip";
import { useCopyOnClick } from "@/components/common/CopyableValue";
import { OpenInLink } from "./parts";
import { cn, plural } from "@/lib/utils";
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

const KIND: Record<ApplianceKind, { label: string; short: string; icon: typeof Router }> = {
  router: { label: "router", short: "router", icon: Router },
  switch: { label: "switch", short: "switch", icon: NetworkIcon },
  ap: { label: "access point", short: "AP", icon: Wifi },
};
const KIND_ORDER: ApplianceKind[] = ["router", "switch", "ap"];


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
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 border-t border-foreground/[0.06] py-2 text-[12.5px] first-of-type:border-t-0 @3xl:grid-cols-[minmax(10rem,14rem)_minmax(0,1fr)_auto]";

function CopyIp({ ip }: { ip: string }) {
  const { copied, copy } = useCopyOnClick(ip);
  return (
    <button
      type="button"
      onClick={copy}
      aria-label={copied ? "Copied" : `Copy management IP ${ip}`}
      title={copied ? "Copied" : `Copy ${ip}`}
      className="grid h-[22px] w-[22px] place-items-center rounded-md text-default-400 transition-colors hover:bg-content3 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50"
    >
      {copied ? <Check size={12} className="text-success" /> : <Copy size={12} />}
    </button>
  );
}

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
  const here = useMemo(
    () =>
      appliances
        .filter((a) => a.site_id === siteId)
        .sort(
          (a, b) =>
            KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
            a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })
        ),
    [appliances, siteId]
  );
  const netById = useMemo(() => new Map(networks.map((n) => [n.id, n])), [networks]);

  const a = overview.appliances;
  const applianceTotal = a.router + a.switch + a.ap;
  const { clusters } = overview;
  if (overview.hosts === 0 && clusters.length === 0 && applianceTotal === 0 && here.length === 0) return null;

  const byKind = KIND_ORDER.filter((k) => a[k] > 0).map((k) => `${a[k]} ${KIND[k].short}`);

  return (
    <Section
      title="What lives here"
      className="@container mb-[18px]"
      right={
        <span className="flex items-center gap-3">
          <span className="max-sm:hidden" title={`A host is at the site all its ${hasOverlays ? "non-overlay " : ""}interfaces are on`}>
            site derived from interfaces
          </span>
          <OpenInLink to={`/hosts?site=${siteId}`}>Open in Hosts</OpenInLink>
        </span>
      }
    >
      <div className="grid grid-cols-2 gap-x-4 gap-y-3 @3xl:grid-cols-3 @3xl:gap-x-0">
        <Stat
          label="Hosts"
          icon={<Server size={12} />}
          value={overview.hosts}
          sub={`${overview.physical} physical · ${plural(overview.virtual, "VM")}`}
        />
        <Stat
          label="Clusters"
          icon={<Layers size={12} />}
          value={clusters.length}
          sub={clusters.map((c) => c.name).join(" · ")}
          className="@3xl:border-l @3xl:pl-[18px]"
        />
        <Stat
          label="Appliances"
          icon={<Router size={12} />}
          value={applianceTotal}
          sub={byKind.join(" · ")}
          className="col-span-2 border-t pt-3 @3xl:col-span-1 @3xl:border-l @3xl:border-t-0 @3xl:pl-[18px] @3xl:pt-0"
        />
      </div>

      {clusters.length > 0 && (
        <>
          <SubHeader label="Clusters" count={clusters.length} />
          <div>
            {clusters.map((c) => (
              <div key={c.id} className={LROW}>
                <Link to={`/clusters/${c.id}`} className="w-fit rounded-full transition-opacity hover:opacity-80">
                  <ClusterChip cluster={c} />
                </Link>
                <span className="col-span-2 row-start-2 min-w-0 text-default-400 @3xl:col-span-1 @3xl:row-start-auto @3xl:truncate">
                  <span className="font-medium text-default-500">{plural(c.hosts, "member")} here</span>
                  {c.guests > 0 && (
                    <>
                      {" · "}
                      {plural(c.guests, "guest")}{" "}
                      <span title="Derived from VM placement, never stored">(placed on its nodes)</span>
                    </>
                  )}
                </span>
                <span className="col-start-2 row-start-1 @3xl:col-start-auto @3xl:row-start-auto">
                  <OpenInLink to={`/clusters/${c.id}`}>Open cluster</OpenInLink>
                </span>
              </div>
            ))}
          </div>
        </>
      )}

      <SubHeader
        label="Appliances"
        count={here.length}
        right={here.length > 0 ? <OpenInLink to={`/appliances?site=${siteId}`}>Open in Appliances</OpenInLink> : undefined}
      />
      {here.length === 0 ? (
        <p className="pt-1 text-xs text-default-400">No appliances at this site.</p>
      ) : (
        <div>
          {here.map((app) => {
            const K = KIND[app.kind];
            const Icon = K.icon;
            const net = app.management_network_id ? netById.get(app.management_network_id) : undefined;
            return (
              <div key={app.id} className={LROW}>
                <span className="flex min-w-0 items-center gap-2">
                  <Icon size={14} aria-hidden className="shrink-0 text-appliance" />
                  <span className="truncate font-mono font-medium">{app.name}</span>
                </span>
                <span className="col-span-2 row-start-2 min-w-0 text-default-400 @3xl:col-span-1 @3xl:row-start-auto @3xl:truncate">
                  <span className="font-medium text-default-500">{K.label}</span>
                  {app.model && <> · {app.model}</>}
                  {app.management_ip ? (
                    <>
                      {" · mgmt "}
                      <span className="font-mono tabular-nums">{app.management_ip}</span>
                      {net && (
                        <>
                          {" on "}
                          <Link to={`/networks/${net.id}`} className="font-mono tabular-nums text-link hover:underline underline-offset-2">
                            {net.subnet}
                          </Link>
                        </>
                      )}
                    </>
                  ) : (
                    " · no management IP"
                  )}
                </span>
                <span className="col-start-2 row-start-1 @3xl:col-start-auto @3xl:row-start-auto">
                  {app.management_ip && <CopyIp ip={app.management_ip} />}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </Section>
  );
}
