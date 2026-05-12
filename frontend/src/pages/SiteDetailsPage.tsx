import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Chip, Spinner } from "@heroui/react";
import {
  ArrowDown,
  ArrowUp,
  Boxes,
  Globe,
  MapPin,
  Network as NetworkIcon,
  RefreshCw,
  Server,
  Trash2,
  Waypoints,
} from "lucide-react";
import { format, formatDistanceToNow } from "date-fns";

import { getSite, deleteSite } from "@/api/endpoints/sites";
import { listNetworks } from "@/api/endpoints/networks";
import { listInterfaces } from "@/api/endpoints/interfaces";
import { listHosts } from "@/api/endpoints/hosts";
import { listVips } from "@/api/endpoints/vips";
import { listSiteVpns } from "@/api/endpoints/siteVpns";
import { listSites } from "@/api/endpoints/sites";
import { DetailsLayout } from "@/components/common/DetailsLayout";
import { DetailsSection } from "@/components/common/DetailsSection";
import { DetailsField } from "@/components/common/DetailsField";
import { EmptyState } from "@/components/common/EmptyState";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { SiteFormModal } from "@/components/sites/SiteFormModal";
import { MiniMap } from "@/components/map/MiniMap";
import { formatBandwidth } from "@/lib/utils";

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
