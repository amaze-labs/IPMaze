import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Spinner } from "@heroui/react";
import { Boxes, Layers, MapPin, Plus, RefreshCw, Trash2 } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import { deleteCluster, listClusters } from "@/api/endpoints/clusters";
import { listHosts, listHostsOverview } from "@/api/endpoints/hosts";
import { listSites } from "@/api/endpoints/sites";
import { listVips } from "@/api/endpoints/vips";
import type { Cluster, Host, HostOverview, Vip } from "@/api/schemas";
import { useSiteAccess } from "@/auth/siteAccess";
import { ClusterBoard } from "@/components/clusters/board/ClusterBoard";
import { ClusterInspector } from "@/components/clusters/board/ClusterInspector";
import { ClusterFormModal } from "@/components/clusters/ClusterFormModal";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { EmptyState } from "@/components/common/EmptyState";
import { NoSiteAccess } from "@/components/common/NoSiteAccess";
import { NotFound } from "@/components/common/NotFound";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { section } from "@/components/common/Section";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem } from "@/components/ui/fields";
import { locale } from "@/i18n";
import { atSite, boardSections, clusterFacts } from "@/lib/clusterBoard";
import { clusterColor } from "@/lib/clusterColor";
import { cn } from "@/lib/utils";
import { useKeepSite, useSiteScopedFilters } from "@/lib/useSiteScope";
import { usePageTitle } from "@/lib/pageTitle";

const NO_CLUSTERS: Cluster[] = [];
const NO_ROWS: HostOverview[] = [];
const NO_VIPS: Vip[] = [];
const NO_HOSTS: Host[] = [];
const ALL_SITES = "__all__";

interface Filters {
  siteId: string | null;
}

/**
 * Clusters board: every cluster at once — hypervisors as node columns with
 * their guests inside, the others as cards. The selection IS the route
 * (`/clusters/:clusterId`): it lights that cluster's hosts on the board and
 * opens its inspector. A cluster stores only a name and a description; the
 * rest comes from the hosts overview. `?site=` narrows the board to the
 * clusters with a member at that site, drawing only those members; a
 * selected cluster of another site stays in the inspector.
 */
export function ClustersPage() {
  const { t } = useTranslation(["clusters", "common"]);
  const { clusterId = null } = useParams<{ clusterId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { canAdd: canWrite, canChange, siteless } = useSiteAccess();
  const [filters, setFilters] = useSiteScopedFilters<Filters>({ siteId: null });
  const siteId = filters.siteId;
  const keepSite = useKeepSite();
  const href = useCallback((id: string) => keepSite(`/clusters/${id}`), [keepSite]);

  const clustersQ = useQuery({ queryKey: ["clusters"], queryFn: listClusters });
  const rowsQ = useQuery({ queryKey: ["hosts", "overview"], queryFn: listHostsOverview });
  const vipsQ = useQuery({ queryKey: ["vips"], queryFn: listVips });
  const sitesQ = useQuery({ queryKey: ["sites"], queryFn: listSites });
  // The editor's member pickers take the plain lists.
  const hostsQ = useQuery({ queryKey: ["hosts"], queryFn: listHosts });

  const clusters = clustersQ.data ?? NO_CLUSTERS;
  const rows = rowsQ.data ?? NO_ROWS;
  const vips = vipsQ.data ?? NO_VIPS;
  const facts = useMemo(() => clusterFacts(clusters, rows, vips), [clusters, rows, vips]);
  const { hypervisors, others } = useMemo(() => boardSections(facts), [facts]);

  const sites = useMemo(
    () => [...(sitesQ.data ?? [])].sort((a, b) => a.name.localeCompare(b.name, locale(), { numeric: true, sensitivity: "base" })),
    [sitesQ.data]
  );
  const siteNames = useMemo(() => new Map(sites.map((s) => [s.id, s.name])), [sites]);
  const siteName = useCallback((id: string) => siteNames.get(id), [siteNames]);
  const hostnames = useMemo(() => new Map(rows.map((r) => [r.id, r.hostname])), [rows]);
  const hostname = useCallback((id: string) => hostnames.get(id), [hostnames]);

  // Sections are decided on the whole inventory, then narrowed: a band or a
  // card stays when one of its members is at the site.
  const scoped = facts.filter((f) => atSite(f, siteId));
  const shownHypervisors = hypervisors.filter((f) => atSite(f, siteId));
  const shownOthers = others.filter((f) => atSite(f, siteId));
  // Looked up in ALL clusters: a selected cluster of another site stays
  // inspectable, and its pill stays so it can be toggled off.
  const selected = facts.find((f) => f.cluster.id === clusterId);
  usePageTitle(selected?.cluster.name, t("common:entities.clusters"));
  const pills = facts.filter((f) => atSite(f, siteId) || f.cluster.id === clusterId);
  const scopeName = siteId ? siteName(siteId) : undefined;
  const notFound = !!clusterId && clustersQ.isSuccess && !selected;

  // The editor gets a SNAPSHOT taken on Edit: a refetch would reset the form.
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Cluster | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  useEffect(() => setDeleteOpen(false), [clusterId]);

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => deleteCluster(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["clusters"] });
      // Members and VIPs lose their cluster_id.
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      queryClient.invalidateQueries({ queryKey: ["vips"] });
      queryClient.invalidateQueries({ queryKey: ["networks"] });
      // The site overview lists its clusters (name, members) and their VIPs count in the allocation.
      queryClient.invalidateQueries({ queryKey: ["sites"] });
      setDeleteOpen(false);
      navigate(keepSite("/clusters"));
    },
  });

  const openCreate = () => {
    setEditing(null);
    setFormOpen(true);
  };

  const loading = clustersQ.isLoading || rowsQ.isLoading;
  const error = clustersQ.error ?? rowsQ.error;

  let body;
  if (loading) {
    body = (
      <div className="flex items-center justify-center py-24">
        <Spinner color="accent" size="lg" />
      </div>
    );
  } else if (error) {
    body = (
      <EmptyState
        icon={<Boxes size={24} />}
        title={t("page.loadError")}
        description={(error as Error).message}
        action={{
          label: t("common:actions.retry"),
          icon: <RefreshCw size={14} />,
          onClick: () => {
            void clustersQ.refetch();
            void rowsQ.refetch();
          },
        }}
      />
    );
  } else if (siteless) {
    body = <NoSiteAccess />;
  } else if (clusters.length === 0) {
    body = (
      <EmptyState
        icon={<Boxes size={24} />}
        title={t("page.emptyTitle")}
        description={t("page.emptyDescription")}
        action={canWrite ? { label: t("page.add"), icon: <Plus size={14} />, onClick: openCreate } : undefined}
      />
    );
  }

  return (
    <div className="animate-fade-in">
      <header className="flex items-center justify-between gap-3 pb-4 sm:pb-5">
        <h1 className="flex items-baseline gap-2 text-2xl font-semibold tracking-tight">
          {t("common:entities.clusters")}
          {!body && (
            <span className="font-mono text-sm font-normal tabular-nums text-default-400">
              · {siteId ? `${scoped.length} / ${clusters.length}` : clusters.length}
            </span>
          )}
        </h1>
        <ReadOnlyTooltip show={!canWrite} whole={siteless}>
          <Button variant="primary" startContent={<Plus size={16} />} isDisabled={!canWrite} aria-label={t("page.add")} onPress={openCreate}>
            <span className="hidden sm:inline">{t("page.add")}</span>
          </Button>
        </ReadOnlyTooltip>
      </header>

      {body ?? (
        <>
          <div className="mb-5 flex flex-col gap-2 md:flex-row md:items-start">
            <SelectInput
              aria-label={t("page.filterBySite")}
              size="sm"
              placeholder={t("page.allSites")}
              value={siteId}
              onChange={(k) => setFilters({ siteId: k == null || k === ALL_SITES ? null : String(k) })}
              isClearable
              isDisabled={sites.length === 0}
              startContent={<MapPin size={13} className="text-default-400" />}
              className="w-full md:w-52 md:shrink-0"
            >
              {[
                <SelectItem key={ALL_SITES} id={ALL_SITES} textValue={t("page.allSites")}>
                  {t("page.allSites")}
                </SelectItem>,
                ...sites.map((s) => (
                  <SelectItem key={s.id} id={s.id} textValue={s.name}>
                    {s.name}
                  </SelectItem>
                )),
              ]}
            </SelectInput>
            <nav
              aria-label={t("common:entities.clusters")}
              className="-mx-4 flex min-w-0 gap-2 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0 md:flex-1 md:py-px"
            >
              {pills.map((f) => {
                const on = f.cluster.id === clusterId;
                const c = clusterColor(f.cluster.id);
                return (
                  <Link
                    key={f.cluster.id}
                    to={on ? keepSite("/clusters") : href(f.cluster.id)}
                    aria-current={on ? "page" : undefined}
                    className={cn(
                      "inline-flex h-[30px] shrink-0 items-center gap-2 rounded-full border px-3 font-mono text-xs font-medium",
                      on ? "" : "border-foreground/[0.08] text-default-600 hover:border-foreground/20"
                    )}
                    style={on ? { borderColor: c.borderColor, background: c.fill, color: c.color } : undefined}
                  >
                    <span aria-hidden className="h-2 w-2 rounded-[3px]" style={{ background: c.color }} />
                    {f.cluster.name}
                    <span className="text-[11px] text-default-400">{f.members.length}</span>
                  </Link>
                );
              })}
            </nav>
          </div>

          <div className={cn("grid gap-5", (selected || notFound) && "xl:grid-cols-[minmax(0,1fr)_340px] xl:items-start")}>
            {shownHypervisors.length + shownOthers.length > 0 ? (
              <ClusterBoard
                hypervisors={shownHypervisors}
                others={shownOthers}
                selectedId={selected ? clusterId : null}
                siteId={siteId}
                siteName={siteName}
                href={href}
              />
            ) : (
              // Empty because of the scope (the inventory is not): say which
              // site, and offer the way out.
              <EmptyState
                icon={<MapPin size={24} />}
                title={scopeName ? t("page.noneInSite", { site: scopeName }) : t("page.noneInThisSite")}
                description={scopeName ? t("page.noMemberAtSite") : t("page.siteGone")}
                action={{ label: t("page.showAllSites"), icon: <Layers size={14} />, onClick: () => setFilters({ siteId: null }) }}
                className="py-16"
              />
            )}
            {selected ? (
              <ClusterInspector
                f={selected}
                hostname={hostname}
                siteName={siteName}
                href={href}
                canWrite={canChange(selected.cluster.id)}
                onEdit={() => {
                  setEditing(selected.cluster);
                  setFormOpen(true);
                }}
                onDelete={() => setDeleteOpen(true)}
                onClose={() => navigate(keepSite("/clusters"))}
              />
            ) : notFound ? (
              <aside className={cn(section, "order-first xl:order-none")}>
                <NotFound icon={<Boxes size={22} />} what={t("page.notFound")} back={{ to: keepSite("/clusters"), label: t("common:entities.clusters") }} className="py-10" />
              </aside>
            ) : null}
          </div>
        </>
      )}

      <ClusterFormModal
        isOpen={formOpen}
        onClose={() => setFormOpen(false)}
        cluster={editing}
        hosts={hostsQ.data ?? NO_HOSTS}
        vips={vips}
        onCreated={(c) => navigate(href(c.id))}
      />
      <ConfirmDialog
        isOpen={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={() => selected && deleteMutation.mutate(selected.cluster.id)}
        title={<Trans t={t} i18nKey="page.deleteTitle" values={{ name: selected?.cluster.name ?? "" }} components={{ mono: <span className="font-mono" /> }} />}
        description={
          <Trans t={t} i18nKey="page.deleteDescription" components={{ b: <span className="font-medium text-foreground" /> }} />
        }
        confirmLabel={t("page.deleteConfirm")}
        cancelLabel={t("common:actions.cancel")}
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMutation.isPending}
      />
    </div>
  );
}
