import { Suspense, lazy, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Chip, Spinner } from "@heroui/react";
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Boxes,
  Globe,
  MapPin,
  Network as NetworkIcon,
  RefreshCw,
  Router,
  Server,
  Trash2,
  Waypoints,
  Wifi as WifiIcon,
} from "lucide-react";
import { format, formatDistanceToNow } from "date-fns";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import {
  getSite,
  deleteSite,
  listSiteSpeedtests,
  listSites,
} from "@/api/endpoints/sites";
import { SiteSpeedtest } from "@/api/schemas";
import { listNetworks } from "@/api/endpoints/networks";
import { listInterfaces } from "@/api/endpoints/interfaces";
import { listHosts } from "@/api/endpoints/hosts";
import { listVips } from "@/api/endpoints/vips";
import { listSiteVpns } from "@/api/endpoints/siteVpns";
import { listAppliances } from "@/api/endpoints/appliances";
import { ApplianceKind } from "@/api/schemas";
import { DetailsLayout } from "@/components/common/DetailsLayout";
import { DetailsSection } from "@/components/common/DetailsSection";
import { DetailsField } from "@/components/common/DetailsField";
import { SITE_PARAM } from "@/lib/useSiteScope";
import { EmptyState } from "@/components/common/EmptyState";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { SiteFormModal } from "@/components/sites/SiteFormModal";
// MiniMap is code-split: react-leaflet + leaflet (+ their CSS) only
// ships once a page that mounts a map renders.
const MiniMap = lazy(() =>
  import("@/components/map/MiniMap").then((m) => ({ default: m.MiniMap }))
);
import { formatBandwidth } from "@/lib/utils";

// Appliance kind → list-row presentation. Colours come from the
// semantic/accent palette (no hardcoded hex), matching AppliancesTable.
const APPLIANCE_KIND_UI: Record<
  ApplianceKind,
  { label: string; icon: typeof Router; base: string; text: string }
> = {
  router: {
    label: "Router",
    icon: Router,
    base: "bg-primary/15 border border-primary/30",
    text: "text-primary-300",
  },
  switch: {
    label: "Switch",
    icon: NetworkIcon,
    base: "bg-secondary/15 border border-secondary/30",
    text: "text-secondary",
  },
  ap: {
    label: "AP",
    icon: WifiIcon,
    base: "bg-warning/15 border border-warning/30",
    text: "text-warning",
  },
};

export function SiteDetailsPage() {
  const { siteId } = useParams<{ siteId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const siteQuery = useQuery({
    queryKey: ["sites", siteId],
    queryFn: () => getSite(siteId as string),
    enabled: !!siteId,
  });
  const networksQuery = useQuery({
    queryKey: ["networks"],
    queryFn: listNetworks,
  });
  const interfacesQuery = useQuery({
    queryKey: ["interfaces"],
    queryFn: listInterfaces,
  });
  const hostsQuery = useQuery({ queryKey: ["hosts"], queryFn: listHosts });
  const vipsQuery = useQuery({ queryKey: ["vips"], queryFn: listVips });
  const sitesQuery = useQuery({ queryKey: ["sites"], queryFn: listSites });
  const vpnsQuery = useQuery({
    queryKey: ["site-vpns"],
    queryFn: () => listSiteVpns(),
  });
  const appliancesQuery = useQuery({
    queryKey: ["appliances"],
    queryFn: listAppliances,
  });
  const speedtestsQuery = useQuery({
    queryKey: ["site-speedtests", siteId],
    queryFn: () => listSiteSpeedtests(siteId as string, { limit: 1 }),
    enabled: !!siteId,
    // The agent reports hourly by default — no need to refetch
    // aggressively from the SPA. A single fetch when the page
    // mounts (plus the standard react-query staleness) is enough.
    staleTime: 60_000,
  });
  // 30-day history for the bandwidth chart. Retention is enforced
  // server-side (30 d, pruned on every agent report), so we just ask
  // for up to 1000 rows and trust the API to have already filtered.
  const speedtestHistoryQuery = useQuery({
    queryKey: ["site-speedtests", siteId, "history"],
    queryFn: () => listSiteSpeedtests(siteId as string, { limit: 1000 }),
    enabled: !!siteId,
    refetchInterval: 60_000,
  });

  const site = siteQuery.data;
  const allNetworks = networksQuery.data ?? [];
  const allInterfaces = interfacesQuery.data ?? [];
  const allHosts = hostsQuery.data ?? [];
  const allVips = vipsQuery.data ?? [];
  const allSites = sitesQuery.data ?? [];
  const allVpns = vpnsQuery.data ?? [];
  const allAppliances = appliancesQuery.data ?? [];

  // ---- derived per-site -----------------------------------------
  const networksHere = useMemo(
    () => (site ? allNetworks.filter((n) => n.site_id === site.id) : []),
    [site, allNetworks]
  );
  const networkIdsHere = useMemo(
    () => new Set(networksHere.map((n) => n.id)),
    [networksHere]
  );
  const interfacesHere = useMemo(
    () =>
      allInterfaces.filter(
        (i) => !!i.network_id && networkIdsHere.has(i.network_id)
      ),
    [allInterfaces, networkIdsHere]
  );
  const hostsHere = useMemo(() => {
    const ids = new Set(interfacesHere.map((i) => i.host_id));
    return allHosts.filter((h) => ids.has(h.id));
  }, [allHosts, interfacesHere]);
  const vipsHere = useMemo(
    () => allVips.filter((v) => networkIdsHere.has(v.network_id)),
    [allVips, networkIdsHere]
  );
  const clusterIdsHere = useMemo(() => {
    const s = new Set<string>();
    for (const h of hostsHere) if (h.cluster_id) s.add(h.cluster_id);
    for (const v of vipsHere) if (v.cluster_id) s.add(v.cluster_id);
    return s;
  }, [hostsHere, vipsHere]);
  const vpnsHere = useMemo(
    () =>
      site
        ? allVpns.filter(
            (v) => v.site_a_id === site.id || v.site_b_id === site.id
          )
        : [],
    [site, allVpns]
  );
  const sitesById = useMemo(
    () => new Map(allSites.map((s) => [s.id, s])),
    [allSites]
  );
  const appliancesHere = useMemo(
    () =>
      site
        ? [...allAppliances]
            .filter((a) => a.site_id === site.id)
            .sort((a, b) =>
              a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
            )
        : [],
    [site, allAppliances]
  );

  const [editOpen, setEditOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const deleteMutation = useMutation({
    mutationFn: async () => deleteSite(siteId as string),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["sites"] });
      // The cascade takes the site's networks and their interfaces with it.
      queryClient.invalidateQueries({ queryKey: ["networks"] });
      queryClient.invalidateQueries({ queryKey: ["interfaces"] });
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      navigate("/sites");
    },
  });

  if (siteQuery.isLoading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner color="accent" size="lg" />
      </div>
    );
  }
  if (siteQuery.isError) {
    return (
      <EmptyState
        icon={<MapPin size={24} />}
        title="Couldn't load this site"
        description={(siteQuery.error as Error).message}
        action={{
          label: "Retry",
          icon: <RefreshCw size={14} />,
          onClick: () => siteQuery.refetch(),
        }}
      />
    );
  }
  if (!site) {
    return (
      <EmptyState
        icon={<MapPin size={24} />}
        title="Site not found"
        description="It may have been deleted, or the link is stale."
        action={{
          label: "Back to sites",
          onClick: () => navigate("/sites"),
        }}
      />
    );
  }

  return (
    <>
      <DetailsLayout
        resourceType="Site"
        title={site.name}
        subtitle={site.description ?? undefined}
        uuid={site.id}
        backTo="/sites"
        backLabel="All sites"
        onEdit={() => setEditOpen(true)}
        onDelete={() => setConfirmDeleteOpen(true)}
        isDeleting={deleteMutation.isPending}
      >
        {/* Location -------------------------------------------------- */}
        <DetailsSection title="Location" icon={<MapPin size={12} />} padded={false}>
          <div className="aspect-[16/6] w-full bg-content2">
            <Suspense
              fallback={<div className="h-full w-full bg-content2/40 animate-pulse" />}
            >
              <MiniMap
                latitude={site.latitude}
                longitude={site.longitude}
                showAttribution
              />
            </Suspense>
          </div>
          <div className="px-5 sm:px-6 py-5 grid grid-cols-1 sm:grid-cols-3 gap-5">
            <DetailsField
              label="Latitude"
              value={site.latitude.toFixed(5)}
              mono
            />
            <DetailsField
              label="Longitude"
              value={site.longitude.toFixed(5)}
              mono
            />
            <DetailsField
              label="Public subnet"
              icon={<Globe size={11} />}
              value={
                site.public_subnet
                  ? site.public_subnet
                  : site.current_public_ip ? (
                      <span>
                        {site.current_public_ip}
                        <span className="ml-1.5 text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium">
                          egress
                        </span>
                      </span>
                    ) : null
              }
              mono
            />
          </div>
        </DetailsSection>

        {/* Bandwidth ------------------------------------------------- */}
        {(site.download_mbps != null || site.upload_mbps != null) && (
          <DetailsSection title="Bandwidth">
            <div className="grid grid-cols-2 gap-5">
              <DetailsField
                label="Download"
                icon={<ArrowDown size={11} />}
                value={
                  site.download_mbps != null
                    ? formatBandwidth(site.download_mbps)
                    : null
                }
                mono
              />
              <DetailsField
                label="Upload"
                icon={<ArrowUp size={11} />}
                value={
                  site.upload_mbps != null
                    ? formatBandwidth(site.upload_mbps)
                    : null
                }
                mono
              />
            </div>
          </DetailsSection>
        )}

        {/* Connectivity (speedtest agent) ---------------------------- */}
        <ConnectivitySection
          publicIp={site.current_public_ip}
          publicIpUpdatedAt={site.public_ip_updated_at}
          latest={speedtestsQuery.data?.[0]}
          isLoading={speedtestsQuery.isLoading}
        />

        {/* Bandwidth history (30 days) ------------------------------- */}
        <BandwidthHistorySection
          history={speedtestHistoryQuery.data}
          isLoading={speedtestHistoryQuery.isLoading}
        />

        {/* Counters strip ------------------------------------------- */}
        <DetailsSection title="At a glance">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <CounterTile
              icon={<NetworkIcon size={14} />}
              label="Networks"
              value={networksHere.length}
              to={`/networks?${SITE_PARAM}=${site.id}`}
            />
            <CounterTile
              icon={<Server size={14} />}
              label="Hosts"
              value={hostsHere.length}
              to={`/hosts?${SITE_PARAM}=${site.id}`}
            />
            <CounterTile
              icon={<Waypoints size={14} />}
              label="VIPs"
              value={vipsHere.length}
              to={`/vips?${SITE_PARAM}=${site.id}`}
            />
            <CounterTile
              icon={<Boxes size={14} />}
              label="Clusters touching"
              value={clusterIdsHere.size}
              to={`/clusters?${SITE_PARAM}=${site.id}`}
            />
          </div>
        </DetailsSection>

        {/* Networks here -------------------------------------------- */}
        <DetailsSection
          title="Networks"
          icon={<NetworkIcon size={12} />}
          rightSlot={
            <span className="text-[10px] font-mono text-default-500">
              {networksHere.length}
            </span>
          }
        >
          {networksHere.length === 0 ? (
            <p className="text-sm text-default-400/70 italic">
              No networks defined for this site yet.
            </p>
          ) : (
            <ul className="divide-y divide-foreground/[0.05] -mx-2">
              {networksHere.map((n) => (
                <li key={n.id}>
                  <Link
                    to={`/networks/${n.id}`}
                    className="w-full text-left px-3 py-3 flex items-center gap-3 hover:bg-foreground/[0.03] rounded-lg transition-colors"
                  >
                    <NetworkIcon
                      size={14}
                      className="text-default-400 shrink-0"
                    />
                    <span className="font-mono font-medium text-sm flex-1 truncate">
                      {n.subnet}
                    </span>
                    {n.vlan != null && (
                      <Chip
                        size="sm"
                        variant="soft"
                        className="h-5 rounded-full bg-primary/15 border border-primary/30"
                      >
                        <Chip.Label className="text-[10px] font-mono uppercase tracking-wider px-1.5 text-primary-300">
                          VLAN {n.vlan}
                        </Chip.Label>
                      </Chip>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </DetailsSection>

        {/* Appliances here ------------------------------------------ */}
        <DetailsSection
          title="Appliances"
          icon={<Router size={12} />}
          rightSlot={
            <span className="text-[10px] font-mono text-default-500">
              {appliancesHere.length}
            </span>
          }
        >
          {appliancesHere.length === 0 ? (
            <p className="text-sm text-default-400/70 italic">
              No appliances defined for this site yet.
            </p>
          ) : (
            <ul className="divide-y divide-foreground/[0.05] -mx-2">
              {appliancesHere.map((a) => {
                const ui = APPLIANCE_KIND_UI[a.kind];
                const KindIcon = ui.icon;
                return (
                  <li key={a.id}>
                    <Link
                      to="/appliances"
                      className="w-full text-left px-3 py-3 flex items-center gap-3 hover:bg-foreground/[0.03] rounded-lg transition-colors"
                    >
                      <KindIcon
                        size={14}
                        className="text-default-400 shrink-0"
                      />
                      <span className="font-mono font-medium text-sm flex-1 truncate">
                        {a.name}
                      </span>
                      {a.management_ip && (
                        <span className="font-mono text-[11px] text-default-500 hidden sm:inline">
                          {a.management_ip}
                        </span>
                      )}
                      <span className="text-[11px] text-default-500 tabular-nums">
                        {a.ports.length} {a.ports.length === 1 ? "port" : "ports"}
                      </span>
                      <Chip
                        size="sm"
                        variant="soft"
                        className={`h-5 rounded-full ${ui.base}`}
                      >
                        <Chip.Label
                          className={`text-[10px] font-mono uppercase tracking-wider px-1.5 ${ui.text}`}
                        >
                          {ui.label}
                        </Chip.Label>
                      </Chip>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </DetailsSection>

        {/* Site-to-site VPNs ---------------------------------------- */}
        {vpnsHere.length > 0 && (
          <DetailsSection
            title="Site-to-site VPNs"
            rightSlot={
              <span className="text-[10px] font-mono text-default-500">
                {vpnsHere.length}
              </span>
            }
          >
            <ul className="divide-y divide-foreground/[0.05] -mx-2">
              {vpnsHere.map((vpn) => {
                const thisIsA = vpn.site_a_id === site.id;
                const thisIp = thisIsA ? vpn.ip_a : vpn.ip_b;
                const peerId = thisIsA ? vpn.site_b_id : vpn.site_a_id;
                const peerIp = thisIsA ? vpn.ip_b : vpn.ip_a;
                const peer = sitesById.get(peerId);
                const inner = (
                  <div className="w-full text-left px-3 py-3 flex items-center gap-2 hover:bg-foreground/[0.03] rounded-lg transition-colors text-sm">
                    <span className="font-mono text-foreground">{thisIp}</span>
                    <span className="text-default-400">↔</span>
                    <span className="text-default-500 flex-1 truncate">
                      {peer?.name ?? "—"}
                    </span>
                    <span className="font-mono text-foreground">{peerIp}</span>
                  </div>
                );
                return (
                  <li key={vpn.id}>
                    {peer ? (
                      <Link to={`/sites/${peer.id}`}>{inner}</Link>
                    ) : (
                      inner
                    )}
                  </li>
                );
              })}
            </ul>
          </DetailsSection>
        )}

        {/* Metadata -------------------------------------------------- */}
        <DetailsSection title="Metadata">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <DetailsField
              label="Created"
              value={
                <span title={format(new Date(site.created_at), "PPpp")}>
                  {formatDistanceToNow(new Date(site.created_at), {
                    addSuffix: true,
                  })}
                </span>
              }
            />
            <DetailsField
              label="Updated"
              value={
                <span title={format(new Date(site.updated_at), "PPpp")}>
                  {formatDistanceToNow(new Date(site.updated_at), {
                    addSuffix: true,
                  })}
                </span>
              }
            />
          </div>
        </DetailsSection>
      </DetailsLayout>

      <SiteFormModal
        isOpen={editOpen}
        onClose={() => setEditOpen(false)}
        site={site}
      />

      <ConfirmDialog
        isOpen={confirmDeleteOpen}
        onClose={() => setConfirmDeleteOpen(false)}
        onConfirm={() => deleteMutation.mutate()}
        title={`Delete "${site.name}"?`}
        description={
          <>
            This will permanently remove the site and{" "}
            <span className="text-foreground font-medium">cascade-delete</span>{" "}
            all networks (and their interfaces) inside it. This action cannot
            be undone.
          </>
        }
        confirmLabel="Delete site"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMutation.isPending}
      />
    </>
  );
}

/**
 * One "at a glance" counter. With `to` it becomes a link to that list,
 * scoped to this site — the shortest path from "12 hosts here" to the
 * hosts themselves, and the same `?site=` hand-off the sidebar uses.
 */
function CounterTile({
  icon,
  label,
  value,
  to,
}: {
  icon: React.ReactNode;
  label: string;
  value: number;
  to?: string;
}) {
  const body = (
    <>
      <div className="flex items-center gap-1.5 text-default-400 mb-1">
        {icon}
        <span className="text-[10px] uppercase tracking-[0.18em] font-medium">
          {label}
        </span>
      </div>
      <div className="text-xl font-mono font-medium tabular-nums">{value}</div>
    </>
  );
  const base =
    "block rounded-2xl border border-foreground/[0.06] bg-foreground/[0.02] px-4 py-3";

  if (!to) return <div className={base}>{body}</div>;
  return (
    <Link
      to={to}
      className={`${base} text-left transition-colors hover:border-primary/40 hover:bg-foreground/[0.04] outline-none focus-visible:ring-1 focus-visible:ring-primary/50`}
    >
      {body}
    </Link>
  );
}

/**
 * Connectivity section — surfaces what the speedtest sidecar agent
 * reports. Empty state points the user at the agent README in the
 * repo; deployment is documented there, not duplicated per site.
 */
function ConnectivitySection({
  publicIp,
  publicIpUpdatedAt,
  latest,
  isLoading,
}: {
  publicIp?: string | null;
  publicIpUpdatedAt?: string | null;
  latest?: {
    measured_at: string;
    download_mbps: number;
    upload_mbps: number;
    ping_ms?: number | null;
    server?: string | null;
    isp?: string | null;
  };
  isLoading: boolean;
}) {
  const hasData = !!latest || !!publicIp;
  return (
    <DetailsSection
      title="Connectivity"
      icon={<Activity size={12} />}
      rightSlot={
        latest ? (
          <span
            className="text-[10px] font-mono text-default-500"
            title={format(new Date(latest.measured_at), "PPpp")}
          >
            {formatDistanceToNow(new Date(latest.measured_at), {
              addSuffix: true,
            })}
          </span>
        ) : null
      }
    >
      {isLoading ? (
        <p className="text-sm text-default-400/70 italic">Loading…</p>
      ) : hasData ? (
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
            <DetailsField
              label="Download"
              icon={<ArrowDown size={11} />}
              value={
                latest ? formatBandwidth(latest.download_mbps) : null
              }
              mono
            />
            <DetailsField
              label="Upload"
              icon={<ArrowUp size={11} />}
              value={
                latest ? formatBandwidth(latest.upload_mbps) : null
              }
              mono
            />
            <DetailsField
              label="Ping"
              value={
                latest?.ping_ms != null
                  ? `${latest.ping_ms.toFixed(1)} ms`
                  : null
              }
              mono
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <DetailsField
              label="Public IP"
              icon={<Globe size={11} />}
              value={publicIp}
              mono
            />
            <DetailsField
              label="Last update"
              value={
                publicIpUpdatedAt ? (
                  <span title={format(new Date(publicIpUpdatedAt), "PPpp")}>
                    {formatDistanceToNow(new Date(publicIpUpdatedAt), {
                      addSuffix: true,
                    })}
                  </span>
                ) : null
              }
            />
          </div>
          {(latest?.server || latest?.isp) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <DetailsField label="Server" value={latest?.server} />
              <DetailsField label="ISP" value={latest?.isp} />
            </div>
          )}
        </div>
      ) : (
        <p className="text-sm text-default-400/80 italic">
          No reports yet. Deploy the{" "}
          <a
            href="https://github.com/IPMaze/IPMaze/blob/main/integrations/speedtest/README.md"
            target="_blank"
            rel="noreferrer"
            className="text-primary-400 hover:text-primary-300 underline-offset-2 hover:underline"
          >
            speedtest agent
          </a>{" "}
          on this site's network to start collecting bandwidth, ping
          and public-IP history.
        </p>
      )}
    </DetailsSection>
  );
}

/**
 * 30-day bandwidth history chart. Renders an empty-state when the
 * agent hasn't reported yet — preferable to an empty chart canvas.
 * Line colours are fixed (download blue / upload red) on purpose:
 * the semantic association is stronger than the accent palette, and
 * a user-picked accent could collide with the chart's two lines.
 */
function BandwidthHistorySection({
  history,
  isLoading,
}: {
  history?: SiteSpeedtest[];
  isLoading: boolean;
}) {
  const chartData = useMemo(() => {
    const list = history ?? [];
    // The API returns DESC; the chart wants ASC.
    return [...list].reverse().map((s) => ({
      t: new Date(s.measured_at).getTime(),
      down: s.download_mbps,
      up: s.upload_mbps,
    }));
  }, [history]);

  return (
    <DetailsSection
      title="Bandwidth history (30 days)"
      icon={<Activity size={12} />}
    >
      {isLoading ? (
        <p className="text-sm text-default-400/70 italic">Loading…</p>
      ) : chartData.length === 0 ? (
        <p className="text-sm text-default-400/70 italic">
          No measurements yet.
        </p>
      ) : (
        <div className="h-[260px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart
              data={chartData}
              margin={{ top: 8, right: 12, left: 0, bottom: 0 }}
            >
              <CartesianGrid
                stroke="rgba(255,255,255,0.06)"
                vertical={false}
              />
              <XAxis
                dataKey="t"
                type="number"
                domain={["dataMin", "dataMax"]}
                scale="time"
                tickFormatter={(ms) =>
                  new Date(ms).toLocaleDateString(undefined, {
                    month: "short",
                    day: "numeric",
                  })
                }
                stroke="rgba(255,255,255,0.4)"
                tick={{ fontSize: 11 }}
              />
              <YAxis
                stroke="rgba(255,255,255,0.4)"
                tick={{ fontSize: 11 }}
                tickFormatter={(v: number) => v.toFixed(0)}
                label={{
                  value: "Mbps",
                  angle: -90,
                  position: "insideLeft",
                  style: {
                    fill: "rgba(255,255,255,0.4)",
                    fontSize: 11,
                  },
                }}
              />
              <Tooltip
                contentStyle={{
                  background: "rgba(20, 20, 28, 0.95)",
                  border: "1px solid rgba(255,255,255,0.08)",
                  borderRadius: 8,
                  fontSize: 12,
                }}
                labelFormatter={(ms) =>
                  new Date(Number(ms)).toLocaleString()
                }
                formatter={(v) =>
                  typeof v === "number" ? `${v.toFixed(1)} Mbps` : String(v)
                }
              />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Line
                type="monotone"
                dataKey="down"
                name="Download"
                stroke="#3B82F6"
                strokeWidth={2}
                dot={false}
              />
              <Line
                type="monotone"
                dataKey="up"
                name="Upload"
                stroke="#EF4444"
                strokeWidth={2}
                dot={false}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </DetailsSection>
  );
}

