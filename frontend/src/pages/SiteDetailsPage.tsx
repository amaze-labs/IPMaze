import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Spinner } from "@heroui/react";
import { MapPin, RefreshCw, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ApiError } from "@/api/client";
import type { Site } from "@/api/schemas";
import { deleteSite, getSite, getSiteOverview, listSites, siteOverviewKey } from "@/api/endpoints/sites";
import { listNetworkUsage, listNetworks } from "@/api/endpoints/networks";
import { listAppliances } from "@/api/endpoints/appliances";
import { listOverlays } from "@/api/endpoints/overlays";
import { useSiteAccess } from "@/auth/siteAccess";
import { BackLink } from "@/components/common/BackLink";
import { ApplianceAddressesGoNote } from "@/components/common/ApplianceAddressesGoNote";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { EmptyState } from "@/components/common/EmptyState";
import { NotFound } from "@/components/common/NotFound";
import { section } from "@/components/common/Section";
import { SiteFormModal } from "@/components/sites/SiteFormModal";
import { SiteDetailHeader } from "@/components/sites/detail/SiteDetailHeader";
import { SiteFactTiles } from "@/components/sites/detail/SiteFactTiles";
import { CloudMachinesSection, CloudNetworkSection } from "@/components/sites/detail/CloudSiteSections";
import { SiteNetworksSection } from "@/components/sites/detail/SiteNetworksSection";
import { SiteLivesHereSection } from "@/components/sites/detail/SiteLivesHereSection";
import { SiteLinksSection } from "@/components/sites/detail/SiteLinksSection";
import { PublicAddressesSection } from "@/components/common/PublicAddressesSection";
import { SiteBandwidthSection } from "@/components/sites/detail/SiteBandwidthSection";
import { SiteLocationSection } from "@/components/sites/detail/SiteLocationSection";
import { RetryNote } from "@/components/sites/detail/parts";
import { useNow } from "@/lib/useNow";
import { holderName } from "@/lib/publicAddressHint";
import { invalidatePublicAddresses } from "@/lib/publicAddresses";
import { Timestamps } from "@/components/common/Timestamps";
import { MentionsSection } from "@/components/pages/MentionsSection";
import { usePageTitle } from "@/lib/pageTitle";
import { locale } from "@/i18n";

const NO_SITES: Site[] = [];

/** A missing, foreign (404) or malformed (422) id: nothing to show. */
const isNotFound = (err: unknown) =>
  err instanceof ApiError && (err.status === 404 || err.status === 422);

/** A 404 will not become a 200 by asking again. */
const retryUnlessNotFound = (count: number, err: unknown) => !isNotFound(err) && count < 1;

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
 * history query, only once the site has a speedtest. Nothing on this page
 * sets up an integration (#190): the speedtest agent's set-up lives in the
 * site editor.
 */
export function SiteDetailsPage() {
  const { t } = useTranslation(["sites", "common"]);
  const { siteId } = useParams<{ siteId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // Kept to some sites they edit theirs, and never delete one (#742).
  const { canWriteAll, canChange } = useSiteAccess();
  const canEdit = canChange(siteId);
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

  // Another site's page (a peer link): nothing carries over.
  useEffect(() => {
    setEditingSite(null);
    setConfirmDeleteOpen(false);
  }, [siteId]);

  const usageById = useMemo(
    () => new Map((usageQuery.data ?? []).map((u) => [u.network_id, u])),
    [usageQuery.data]
  );

  const deleteMutation = useMutation({
    mutationFn: async () => deleteSite(siteId as string),
    onSuccess: () => {
      // The cascade takes the site's networks and their interfaces with it,
      // and its public addresses.
      invalidatePublicAddresses(queryClient);
      queryClient.invalidateQueries({ queryKey: ["wifis"] });
      queryClient.invalidateQueries({ queryKey: ["appliances"] });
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

  usePageTitle(site?.name, t("common:entities.sites"));
  if (siteQuery.isLoading) {
    // The page's chrome stays (the way back), the content area spins.
    return (
      <div className="pb-12">
        <BackLink to="/sites" label={t("common:entities.sites")} className="mb-3" />
        <div className="flex items-center justify-center py-24">
          <Spinner color="accent" size="lg" />
        </div>
      </div>
    );
  }
  if (notFound || (!site && !siteQuery.isError)) {
    return (
      <NotFound
        icon={<MapPin size={24} />}
        what={t("common:fields.site")}
        back={{ to: "/sites", label: t("common:entities.sites") }}
      />
    );
  }
  if (!site) {
    return (
      <EmptyState
        icon={<MapPin size={24} />}
        title={t("detail.loadError")}
        description={(siteQuery.error as Error).message}
        action={{ label: t("common:actions.retry"), icon: <RefreshCw size={14} />, onClick: () => siteQuery.refetch() }}
      />
    );
  }

  const networks = networksQuery.data ?? [];
  // What the site takes with it (#610): its records, not its networks' subnets.
  const recorded = overview?.public_addresses.filter((r) => r.id) ?? [];
  const holders = [...new Map(recorded.flatMap((r) => (r.holder ? [[r.holder.id, holderName(r.holder)] as const] : []))).values()];
  const deleteText = [
    t("detail.delete.description"),
    recorded.length > 0 && t("detail.delete.addresses", { count: recorded.length }),
    holders.length > 0 && t("detail.delete.holders", { names: new Intl.ListFormat(locale(), { type: "conjunction" }).format(holders) }),
  ]
    .filter(Boolean)
    .join(" ");
  const openEdit = () => setEditingSite(site);
  const networksError = networksQuery.isError
    ? { what: t("detail.what.networks"), error: networksQuery.error, onRetry: () => void networksQuery.refetch() }
    : usageQuery.isError
      ? { what: t("detail.what.usage"), error: usageQuery.error, onRetry: () => void usageQuery.refetch() }
      : undefined;

  return (
    <div className="animate-fade-in pb-12">
      <SiteDetailHeader
        site={site}
        overview={overview}
        canEdit={canEdit}
        canDelete={canWriteAll}
        onEdit={openEdit}
        onDelete={() => setConfirmDeleteOpen(true)}
        isDeleting={deleteMutation.isPending}
        now={now}
      />

      <SiteFactTiles
        site={site}
        overview={overview}
        canWrite={canEdit}
        onEdit={openEdit}
        now={now}
      />

      {site.cloud && overview && (
        <CloudNetworkSection
          site={site}
          overview={overview}
          appliances={appliancesQuery.data ?? []}
          sites={sitesQuery.data ?? NO_SITES}
          networks={networks}
        />
      )}

      {/* A cloud site has its subnets before its addresses. */}
      {overview && !site.cloud && (
        <PublicAddressesSection
          uplinks={overview.uplinks}
          rows={overview.public_addresses}
          detected={overview.detected}
          subscription={site}
          cloud={site.cloud}
          siteId={site.id}
        />
      )}

      <SiteNetworksSection
        siteId={site.id}
        networks={networks}
        usageById={usageById}
        overlayRoutes={overview?.overlay_routes ?? []}
        overlays={overlaysQuery.data}
        cloudSubnets={site.cloud ? overview?.subnets : undefined}
        error={networksError}
      />

      {overview && site.cloud && (
        <PublicAddressesSection
          uplinks={overview.uplinks}
          rows={overview.public_addresses}
          detected={overview.detected}
          subscription={site}
          cloud
          siteId={site.id}
        />
      )}

      {overviewQuery.isLoading ? (
        // What lives here + Links: hold their place (each ~200px at desktop
        // with a few rows, taller once stacked on a phone) so Bandwidth
        // doesn't jump when the overview lands.
        <div aria-busy="true" aria-label={t("detail.loadingLivesHere")}>
          <div className={`${section} mb-[18px] h-[320px] animate-pulse sm:h-[200px]`} />
          <div className={`${section} mb-[18px] h-[260px] animate-pulse sm:h-[200px]`} />
        </div>
      ) : overviewQuery.isError && !isNotFound(overviewQuery.error) ? (
        <RetryNote error={overviewQuery.error} onRetry={() => void overviewQuery.refetch()}>
          {t("detail.overviewError")}
        </RetryNote>
      ) : null}

      {overview && !site.cloud && (
        <SiteLivesHereSection
          siteId={site.id}
          overview={overview}
          appliances={appliancesQuery.data ?? []}
          networks={networks}
          hasOverlays={(overlaysQuery.data?.length ?? 0) > 0}
        />
      )}

      {overview && <SiteLinksSection site={site} overview={overview} sites={sitesQuery.data ?? NO_SITES} appliances={site.cloud ? appliancesQuery.data : undefined} />}

      {overview && site.cloud && <CloudMachinesSection siteId={site.id} overview={overview} />}

      <SiteBandwidthSection site={site} />

      <SiteLocationSection site={site} />

      <MentionsSection link={{ kind: "site", id: site.id }} />

      <Timestamps id={site.id} created={site.created_at} updated={site.updated_at} className="px-1" />

      <SiteFormModal
        isOpen={editingSite !== null}
        onClose={() => setEditingSite(null)}
        site={editingSite}
        // Deleted from the editor: this page has nothing left to show.
      />

      <ConfirmDialog
        isOpen={confirmDeleteOpen}
        onClose={() => setConfirmDeleteOpen(false)}
        onConfirm={() => deleteMutation.mutate()}
        title={t("detail.delete.title", { name: site.name })}
        description={
          <>
            {deleteText}
            {/* Its own appliances go whole: only another site's lose one (#624). */}
            <ApplianceAddressesGoNote
              appliances={(appliancesQuery.data ?? []).filter((a) => a.site_id !== site.id)}
              networkIds={new Set(networks.filter((n) => n.site_id === site.id).map((n) => n.id))}
              unknown={appliancesQuery.isError}
            />
          </>
        }
        confirmLabel={t("detail.delete.confirm")}
        cancelLabel={t("common:actions.cancel")}
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMutation.isPending}
      />
    </div>
  );
}
