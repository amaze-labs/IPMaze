import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Spinner } from "@heroui/react";
import { Plus, Server, RefreshCw, FilterX } from "lucide-react";

import { listHosts } from "@/api/endpoints/hosts";
import { listLabels } from "@/api/endpoints/labels";
import { listClusters } from "@/api/endpoints/clusters";
import { listInterfaces } from "@/api/endpoints/interfaces";
import { listNetworks } from "@/api/endpoints/networks";
import { listSites } from "@/api/endpoints/sites";
import { Host, Interface } from "@/api/schemas";
import { HostsTable } from "@/components/hosts/HostsTable";
import { HostFormModal } from "@/components/hosts/HostFormModal";
import {
  HostsFilterBar,
  HostsFilters,
  emptyHostsFilters,
} from "@/components/hosts/HostsFilterBar";
import { EmptyState } from "@/components/common/EmptyState";
import { Button } from "@/components/ui/Button";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { useSiteScopedFilters } from "@/lib/useSiteScope";

export function HostsPage() {
  const { canWrite } = useTenant();
  // Two separate modal-driven states:
  //   - `createModalOpen` is for the New-host flow at the top of the
  //     page.
  //   - `editingHost` opens the same form modal pre-filled with an
  //     existing host — from the per-row pencil OR from the row itself
  //     (#143), so the list behaves like the appliances one.
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [editingHost, setEditingHost] = useState<Host | null>(null);
  const [filters, setFilters] = useSiteScopedFilters<HostsFilters>(emptyHostsFilters);

  const hostsQuery = useQuery({
    queryKey: ["hosts"],
    queryFn: listHosts,
  });
  const labelsQuery = useQuery({
    queryKey: ["labels"],
    queryFn: listLabels,
  });
  const interfacesQuery = useQuery({
    queryKey: ["interfaces"],
    queryFn: listInterfaces,
  });
  const networksQuery = useQuery({
    queryKey: ["networks"],
    queryFn: listNetworks,
  });
  const sitesQuery = useQuery({
    queryKey: ["sites"],
    queryFn: listSites,
  });
  const clustersQuery = useQuery({
    queryKey: ["clusters"],
    queryFn: listClusters,
  });

  const hosts = hostsQuery.data ?? [];
  const labels = labelsQuery.data ?? [];
  const interfaces = interfacesQuery.data ?? [];
  const networks = networksQuery.data ?? [];
  const sites = sitesQuery.data ?? [];
  const clusters = clustersQuery.data ?? [];

  const isLoading =
    hostsQuery.isLoading ||
    labelsQuery.isLoading ||
    interfacesQuery.isLoading ||
    networksQuery.isLoading ||
    sitesQuery.isLoading;
  const isError =
    hostsQuery.isError ||
    labelsQuery.isError ||
    interfacesQuery.isError ||
    networksQuery.isError ||
    sitesQuery.isError;
  const error =
    hostsQuery.error ??
    labelsQuery.error ??
    interfacesQuery.error ??
    networksQuery.error ??
    sitesQuery.error;

  const openCreate = () => setCreateModalOpen(true);
  // A row click opens the editor, the way an appliance row does (#143): that
  // is where interfaces, cabling, bonds and placement live, so routing through
  // a read-only page first was a detour. The page is still reachable — the
  // editor links to it, and so does the topology inspector.
  const openEdit = (host: Host) => setEditingHost(host);

  // ---- Filtering ---------------------------------------------------------
  const networksById = useMemo(
    () => new Map(networks.map((n) => [n.id, n])),
    [networks]
  );

  const interfacesByHost = useMemo(() => {
    const m = new Map<string, Interface[]>();
    for (const iface of interfaces) {
      const list = m.get(iface.host_id);
      if (list) list.push(iface);
      else m.set(iface.host_id, [iface]);
    }
    return m;
  }, [interfaces]);

  const filteredHosts = useMemo(() => {
    const q = filters.search.trim().toLowerCase();
    return hosts.filter((host) => {
      // Type
      if (filters.type !== "all" && (host.kind ?? "physical") !== filters.type)
        return false;

      // Labels (any-of)
      if (filters.labelIds.length > 0) {
        const hasAny = filters.labelIds.some((id) =>
          host.label_ids.includes(id)
        );
        if (!hasAny) return false;
      }

      const hostIfaces = interfacesByHost.get(host.id) ?? [];

      // Network
      if (filters.networkId) {
        if (!hostIfaces.some((i) => i.network_id === filters.networkId))
          return false;
      }

      // Site (via interfaces → network → site)
      if (filters.siteId) {
        const hasSite = hostIfaces.some((i) => {
          const net = i.network_id ? networksById.get(i.network_id) : undefined;
          return net?.site_id === filters.siteId;
        });
        if (!hasSite) return false;
      }

      // Free-text search across hostname, description, interface name & IP
      if (q) {
        const matches =
          host.hostname.toLowerCase().includes(q) ||
          (host.description?.toLowerCase().includes(q) ?? false) ||
          hostIfaces.some(
            (i) =>
              (i.ip?.toLowerCase().includes(q) ?? false) ||
              i.name.toLowerCase().includes(q)
          );
        if (!matches) return false;
      }

      return true;
    });
  }, [hosts, filters, interfacesByHost, networksById]);

  const totalCount = hosts.length;
  const visibleCount = filteredHosts.length;
  const isFiltered =
    filters.search.trim() !== "" ||
    filters.type !== "all" ||
    filters.labelIds.length > 0 ||
    filters.siteId !== null ||
    filters.networkId !== null;

  return (
    <div className="animate-fade-in">
      <header className="flex flex-col gap-4 pb-5 sm:pb-7">
        <div className="flex items-start sm:items-end justify-between gap-3 sm:gap-4 flex-col sm:flex-row">
          <div>
            <p className="text-[10px] uppercase tracking-[0.22em] text-default-400 font-medium mb-2.5 inline-flex items-center gap-2">
              <span className="relative flex h-1.5 w-1.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-75" />
                <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-primary" />
              </span>
              Inventory
            </p>
            <h1 className="text-2xl sm:text-3xl md:text-4xl font-semibold tracking-tight flex items-baseline gap-3">
              <span className="bg-gradient-text bg-clip-text text-transparent">
                Hosts
              </span>
              <span className="text-base text-default-400 font-mono tabular-nums">
                {isFiltered
                  ? `${String(visibleCount).padStart(2, "0")} / ${String(totalCount).padStart(2, "0")}`
                  : String(totalCount).padStart(2, "0")}
              </span>
            </h1>
            <p className="text-sm text-default-500 mt-2 leading-relaxed">
              Servers, appliances and virtual machines on your infrastructure.
            </p>
          </div>

          <ReadOnlyTooltip show={!canWrite}>
            <Button
              variant="primary"
              startContent={<Plus size={16} />}
              className="!rounded-full shadow-glow-sm font-medium w-full sm:w-auto"
              isDisabled={!canWrite}
              onPress={openCreate}
            >
              New host
            </Button>
          </ReadOnlyTooltip>
        </div>
      </header>

      {isLoading ? (
        <div className="flex items-center justify-center py-24">
          <Spinner color="accent" size="lg" />
        </div>
      ) : isError ? (
        <EmptyState
          icon={<Server size={24} />}
          title="Couldn't load hosts"
          description={(error as Error).message}
          action={{
            label: "Retry",
            icon: <RefreshCw size={14} />,
            onClick: () => {
              hostsQuery.refetch();
              labelsQuery.refetch();
              interfacesQuery.refetch();
              networksQuery.refetch();
              sitesQuery.refetch();
            },
          }}
        />
      ) : hosts.length === 0 ? (
        <EmptyState
          icon={<Server size={24} />}
          title="No hosts yet"
          description="Add your first host to start tracking devices, servers and virtual machines on your infrastructure."
          action={
            canWrite
              ? {
                  label: "Create your first host",
                  icon: <Plus size={14} />,
                  onClick: openCreate,
                }
              : undefined
          }
        />
      ) : (
        <>
          <HostsFilterBar
            value={filters}
            onChange={setFilters}
            labels={labels}
            sites={sites}
            networks={networks}
          />

          {filteredHosts.length === 0 ? (
            <EmptyState
              icon={<Server size={24} />}
              title="No hosts match these filters"
              description="Try adjusting your search, or clear the filters to see all hosts."
              action={{
                label: "Clear filters",
                icon: <FilterX size={14} />,
                onClick: () => setFilters(emptyHostsFilters),
              }}
            />
          ) : (
            <HostsTable
              hosts={filteredHosts}
              labels={labels}
              interfaces={interfaces}
              clusters={clusters}
              onOpen={openEdit}
              onEdit={openEdit}
            />
          )}
        </>
      )}

      {/* Create flow */}
      <HostFormModal
        isOpen={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        host={null}
        labels={labels}
        clusters={clusters}
      />

      {/* Inline-edit flow triggered by the per-row pencil button */}
      <HostFormModal
        isOpen={!!editingHost}
        onClose={() => setEditingHost(null)}
        host={editingHost}
        labels={labels}
        clusters={clusters}
      />
    </div>
  );
}
