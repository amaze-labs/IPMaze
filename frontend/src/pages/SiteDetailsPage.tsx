import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Chip, Spinner } from "@heroui/react";
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Boxes,
  Check,
  Copy,
  Globe,
  MapPin,
  Network as NetworkIcon,
  RefreshCw,
  Server,
  Trash2,
  Waypoints,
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
import { DetailsLayout } from "@/components/common/DetailsLayout";
import { DetailsSection } from "@/components/common/DetailsSection";
import { DetailsField } from "@/components/common/DetailsField";
import { EmptyState } from "@/components/common/EmptyState";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { SiteFormModal } from "@/components/sites/SiteFormModal";
import { MiniMap } from "@/components/map/MiniMap";
import { copyToClipboard, formatBandwidth } from "@/lib/utils";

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
    () => allInterfaces.filter((i) => networkIdsHere.has(i.network_id)),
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

  const [editOpen, setEditOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const deleteMutation = useMutation({
    mutationFn: async () => deleteSite(siteId as string),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["sites"] });
      queryClient.invalidateQueries({ queryKey: ["networks"] });
      queryClient.invalidateQueries({ queryKey: ["interfaces"] });
      navigate("/sites");
    },
  });

  if (siteQuery.isLoading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner color="primary" size="lg" />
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
            <MiniMap latitude={site.latitude} longitude={site.longitude} />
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
              value={site.public_subnet}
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
          siteId={site.id}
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
            />
            <CounterTile
              icon={<Server size={14} />}
              label="Hosts"
              value={hostsHere.length}
            />
            <CounterTile
              icon={<Waypoints size={14} />}
              label="VIPs"
              value={vipsHere.length}
            />
            <CounterTile
              icon={<Boxes size={14} />}
              label="Clusters touching"
              value={clusterIdsHere.size}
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
                        variant="flat"
                        classNames={{
                          base: "h-5 bg-primary/15 border border-primary/30",
                          content:
                            "text-[10px] font-mono uppercase tracking-wider px-1.5 text-primary-300",
                        }}
                      >
                        VLAN {n.vlan}
                      </Chip>
                    )}
                  </Link>
                </li>
              ))}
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

function CounterTile({
  icon,
  label,
  value,
}: {
  icon: React.ReactNode;
  label: string;
  value: number;
}) {
  return (
    <div className="rounded-2xl border border-foreground/[0.06] bg-foreground/[0.02] px-4 py-3">
      <div className="flex items-center gap-1.5 text-default-400 mb-1">
        {icon}
        <span className="text-[10px] uppercase tracking-[0.18em] font-medium">
          {label}
        </span>
      </div>
      <div className="text-xl font-mono font-medium tabular-nums">{value}</div>
    </div>
  );
}

/**
 * Connectivity section — surfaces what the speedtest sidecar agent
 * reports. Always rendered, even when no report has landed yet: the
 * empty state doubles as onboarding by showing the docker-run snippet
 * the user needs to deploy the agent for this Site.
 */
function ConnectivitySection({
  siteId,
  publicIp,
  publicIpUpdatedAt,
  latest,
  isLoading,
}: {
  siteId: string;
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
        <p className="text-sm text-default-400/70 italic">
          No reports yet. Deploy the speedtest agent below to start
          collecting bandwidth, ping and public-IP history for this site.
        </p>
      )}

      <div className="mt-5">
        <div className="flex items-center gap-1.5 mb-1">
          <span className="text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium">
            Run the agent for this site
          </span>
        </div>
        <AgentSnippet siteId={siteId} />
        <p className="text-[11px] text-default-400/80 leading-relaxed mt-2">
          Replace <span className="font-mono">YOUR_TOKEN</span> with a
          token from <span className="font-medium">Settings → API token</span>{" "}
          and <span className="font-mono">YOUR_IPMAZE_URL</span> with how
          the agent reaches this instance.
        </p>
      </div>
    </DetailsSection>
  );
}

/**
 * 30-day bandwidth history chart. Renders an empty-state when the
 * agent hasn't reported yet — preferable to an empty chart canvas.
 * Line colours follow the user's accent (CSS vars), with a hardcoded
 * violet fallback per project convention.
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
                stroke="var(--accent-500, #8B5CF6)"
                strokeWidth={2}
                dot={false}
              />
              <Line
                type="monotone"
                dataKey="up"
                name="Upload"
                stroke="var(--accent-300, #C4B5FD)"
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

function AgentSnippet({ siteId }: { siteId: string }) {
  const [copied, setCopied] = useState(false);
  const snippet =
    `docker run -d --name ipmaze-agent --restart unless-stopped \\\n` +
    `  -e IPMAZE_URL=YOUR_IPMAZE_URL \\\n` +
    `  -e IPMAZE_SITE_ID=${siteId} \\\n` +
    `  -e IPMAZE_TOKEN=YOUR_TOKEN \\\n` +
    `  ghcr.io/ipmaze/ipmaze-agent:test-latest`;
  const onCopy = async () => {
    const ok = await copyToClipboard(snippet);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    }
  };
  return (
    <div className="relative rounded-2xl border border-foreground/[0.06] bg-content2/40 px-4 py-3 font-mono text-[11px] leading-relaxed text-foreground/90 overflow-x-auto">
      <button
        type="button"
        onClick={onCopy}
        className="absolute top-2 right-2 inline-flex items-center gap-1 rounded-full bg-content1/80 border border-foreground/[0.06] text-default-400 hover:text-foreground hover:border-primary/40 px-2 py-0.5 text-[10px] uppercase tracking-[0.18em] transition-colors"
        title={copied ? "Copied" : "Copy"}
      >
        {copied ? <Check size={10} /> : <Copy size={10} />}
        {copied ? "Copied" : "Copy"}
      </button>
      <pre className="whitespace-pre m-0">{snippet}</pre>
    </div>
  );
}
