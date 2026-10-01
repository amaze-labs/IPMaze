import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Spinner } from "@heroui/react";
import { format, formatDistanceToNow } from "date-fns";
import { ArrowLeft, MapPin, RefreshCw, Trash2 } from "lucide-react";

import { ApiError } from "@/api/client";
import type { Site } from "@/api/schemas";
import { deleteSite, getSite, getSiteOverview, listSites, siteOverviewKey, updateSite } from "@/api/endpoints/sites";
import { listNetworkUsage, listNetworks } from "@/api/endpoints/networks";
import { listAppliances } from "@/api/endpoints/appliances";
import { listOverlays } from "@/api/endpoints/overlays";
import { useTenant } from "@/auth/TenantContext";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { EmptyState } from "@/components/common/EmptyState";
import { UuidChip } from "@/components/common/UuidChip";
import { SiteFormModal } from "@/components/sites/SiteFormModal";
import { SiteDetailHeader } from "@/components/sites/detail/SiteDetailHeader";
import { SiteFactTiles } from "@/components/sites/detail/SiteFactTiles";
import { SiteNetworksSection } from "@/components/sites/detail/SiteNetworksSection";
import { SiteLivesHereSection } from "@/components/sites/detail/SiteLivesHereSection";
import { SiteLinksSection } from "@/components/sites/detail/SiteLinksSection";
import { SiteBandwidthSection } from "@/components/sites/detail/SiteBandwidthSection";
import { SiteLocationSection } from "@/components/sites/detail/SiteLocationSection";
import { RetryNote } from "@/components/sites/detail/parts";
import { useNow } from "@/lib/useNow";

const NO_SITES: Site[] = [];

/** A missing, foreign (404) or malformed (422) id: nothing to show. */
const isNotFound = (err: unknown) =>
  err instanceof ApiError && (err.status === 404 || err.status === 422);

/** A 404 will not become a 200 by asking again. */
const retryUnlessNotFound = (count: number, err: unknown) => !isNotFound(err) && count < 1;

function When({ label, iso }: { label: string; iso: string }) {
  const d = new Date(iso);
  return (
    <span>
      {label}{" "}
      <span className="text-default-500" title={format(d, "PPpp")}>
        {formatDistanceToNow(d, { addSuffix: true })}
      </span>
    </span>
  );
}

/**
 * `/sites/:siteId` — the answer-first site detail (spec §3.3). Order:
 * header → fact tiles → networks → what lives here → links to other sites
 * → bandwidth (30 days) → location → footer. A section with nothing to say
 * is omitted (each section decides, and returns null).
 *
 * Reads (§3.1): the site, its overview row (`siteOverviewKey`, which every
 * VPN write invalidates), the networks + their usage (the Networks page's
 * cache), the overlays (same cache, for the "overlay" pill on an overlay's
 * own range network — a failure only loses the pill), the appliances, and
 * every site for the peers' names. The bandwidth section runs its own
 * history query.
 */
export function SiteDetailsPage() {
  const { siteId } = useParams<{ siteId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const now = useNow();

  const siteQuery = useQuery({
    queryKey: ["sites", siteId],
    queryFn: () => getSite(siteId as string),
    enabled: !!siteId,
    retry: retryUnlessNotFound,
  });
  const overviewQuery = useQuery({
    queryKey: siteOverviewKey(siteId ?? ""),
    queryFn: () => getSiteOverview(siteId as string),
    enabled: !!siteId,
    retry: retryUnlessNotFound,
  });
  const networksQuery = useQuery({ queryKey: ["networks"], queryFn: listNetworks });
  const usageQuery = useQuery({ queryKey: ["networks", "usage"], queryFn: listNetworkUsage });
  const overlaysQuery = useQuery({ queryKey: ["overlays"], queryFn: listOverlays });
  const appliancesQuery = useQuery({ queryKey: ["appliances"], queryFn: listAppliances });
  const sitesQuery = useQuery({ queryKey: ["sites"], queryFn: listSites });

  // The editor's site is a SNAPSHOT taken when Edit is pressed: a focus
  // refetch of `["sites", id]` (switching back to the tab mid-edit) hands
  // out a fresh object, and giving the modal that would reset the form and
  // lose what was typed.
  const [editingSite, setEditingSite] = useState<Site | null>(null);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  // "Don't expect an agent here" (#180). The flag rides on the site rows:
  // ["sites"] covers both the list (cards) and this page's row.
  const agentNotExpectedMutation = useMutation({
    mutationFn: async () => updateSite(siteId as string, { speedtest_expected: false }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["sites"] }),
  });

  // Another site's page (a peer link): nothing carries over.
  useEffect(() => {
    setEditingSite(null);
    setConfirmDeleteOpen(false);
    agentNotExpectedMutation.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- per site only
  }, [siteId]);

  const usageById = useMemo(
    () => new Map((usageQuery.data ?? []).map((u) => [u.network_id, u])),
    [usageQuery.data]
  );

  const deleteMutation = useMutation({
    mutationFn: async () => deleteSite(siteId as string),
    onSuccess: () => {
      // The cascade takes the site's networks and their interfaces with it.
      queryClient.invalidateQueries({ queryKey: ["sites"] });
      queryClient.invalidateQueries({ queryKey: ["networks"] });
      queryClient.invalidateQueries({ queryKey: ["interfaces"] });
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      queryClient.invalidateQueries({ queryKey: ["topology"] });
      navigate("/sites");
    },
  });

  const site = siteQuery.data;
  const overview = overviewQuery.data;
  // A refetch that fails keeps the last good `data`: after a delete (from
  // the editor, another tab) or a tenant switch the query 404s while `site`
  // still holds the old row. The error decides, not the stale row.
  const notFound = siteQuery.isError && isNotFound(siteQuery.error);

  if (siteQuery.isLoading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner color="accent" size="lg" />
      </div>
    );
  }
  if (notFound || (!site && !siteQuery.isError)) {
    return (
      <EmptyState
        icon={<MapPin size={24} />}
        title="Site not found"
        description="It may have been deleted, it is outside the current scope, or the link is stale."
        action={{ label: "Back to sites", icon: <ArrowLeft size={14} />, onClick: () => navigate("/sites") }}
      />
    );
  }
  if (!site) {
    return (
      <EmptyState
        icon={<MapPin size={24} />}
        title="Couldn't load this site"
        description={(siteQuery.error as Error).message}
        action={{ label: "Retry", icon: <RefreshCw size={14} />, onClick: () => siteQuery.refetch() }}
      />
    );
  }

  const networks = networksQuery.data ?? [];
  const openEdit = () => setEditingSite(site);
  const networksError = networksQuery.isError
    ? { what: "the networks", error: networksQuery.error, onRetry: () => void networksQuery.refetch() }
    : usageQuery.isError
      ? { what: "the networks' usage", error: usageQuery.error, onRetry: () => void usageQuery.refetch() }
      : undefined;

  return (
    <div className="animate-fade-in pb-12">
      <SiteDetailHeader
        site={site}
        overview={overview}
        canWrite={canWrite}
        onEdit={openEdit}
        onDelete={() => setConfirmDeleteOpen(true)}
        isDeleting={deleteMutation.isPending}
        now={now}
      />

      <SiteFactTiles
        site={site}
        canWrite={canWrite}
        onEdit={openEdit}
        onAgentNotExpected={() => agentNotExpectedMutation.mutate()}
        agentNotExpectedPending={agentNotExpectedMutation.isPending}
        agentNotExpectedError={agentNotExpectedMutation.isError ? (agentNotExpectedMutation.error as Error).message : null}
        now={now}
      />

      <SiteNetworksSection
        siteId={site.id}
        networks={networks}
        usageById={usageById}
        overlayRoutes={overview?.overlay_routes ?? []}
        overlays={overlaysQuery.data}
        error={networksError}
      />

      {overviewQuery.isLoading ? (
        // What lives here + Links: hold their place (each ~200px at desktop
        // with a few rows, taller once stacked on a phone) so Bandwidth
        // doesn't jump when the overview lands.
        <div aria-busy="true" aria-label="Loading what lives here and the links">
          <div className="mb-3.5 h-[320px] animate-pulse rounded-3xl border border-foreground/[0.06] bg-content1/60 sm:h-[200px]" />
          <div className="mb-3.5 h-[260px] animate-pulse rounded-3xl border border-foreground/[0.06] bg-content1/60 sm:h-[200px]" />
        </div>
      ) : overviewQuery.isError && !isNotFound(overviewQuery.error) ? (
        <RetryNote error={overviewQuery.error} onRetry={() => void overviewQuery.refetch()}>
          Couldn&apos;t load what lives here and the links to other sites
        </RetryNote>
      ) : null}

      {overview && (
        <SiteLivesHereSection
          siteId={site.id}
          overview={overview}
          appliances={appliancesQuery.data ?? []}
          networks={networks}
        />
      )}

      {overview && <SiteLinksSection siteId={site.id} overview={overview} sites={sitesQuery.data ?? NO_SITES} />}

      <SiteBandwidthSection site={site} />

      <SiteLocationSection site={site} />

      <footer className="flex flex-wrap items-center gap-x-5 gap-y-2 px-1 text-[11.5px] text-default-400">
        <UuidChip value={site.id} truncate={false} />
        <When label="Created" iso={site.created_at} />
        <When label="Updated" iso={site.updated_at} />
      </footer>

      <SiteFormModal
        isOpen={editingSite !== null}
        onClose={() => setEditingSite(null)}
        site={editingSite}
        // Deleted from the editor: this page has nothing left to show.
        onDeleted={() => navigate("/sites")}
      />

      <ConfirmDialog
        isOpen={confirmDeleteOpen}
        onClose={() => setConfirmDeleteOpen(false)}
        onConfirm={() => deleteMutation.mutate()}
        title={`Delete "${site.name}"?`}
        description={
          <>
            This will permanently remove the site and{" "}
            <span className="text-foreground font-medium">cascade-delete</span> all networks (and their
            interfaces) inside it. This action cannot be undone.
          </>
        }
        confirmLabel="Delete site"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMutation.isPending}
      />
    </div>
  );
}
