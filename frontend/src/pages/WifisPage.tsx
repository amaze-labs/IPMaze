import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Spinner } from "@heroui/react";
import { FilterX, Plus, Wifi as WifiIcon, RefreshCw } from "lucide-react";

import { listWifis } from "@/api/endpoints/wifis";
import { listNetworks } from "@/api/endpoints/networks";
import { listAppliances } from "@/api/endpoints/appliances";
import { listSites } from "@/api/endpoints/sites";
import { Wifi } from "@/api/schemas";
import { WifiSiteRef } from "@/components/wifis/WifiCard";
import { WifisGrid } from "@/components/wifis/WifisGrid";
import { WifiFormModal } from "@/components/wifis/WifiFormModal";
import {
  WifisFilterBar,
  WifisFilters,
  emptyWifisFilters,
} from "@/components/wifis/WifisFilterBar";
import { EmptyState } from "@/components/common/EmptyState";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Button } from "@/components/ui/Button";
import { useTenant } from "@/auth/TenantContext";
import { useSiteScopedFilters } from "@/lib/useSiteScope";

export function WifisPage() {
  const { canWrite } = useTenant();
  const [editing, setEditing] = useState<Wifi | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [filters, setFilters] = useSiteScopedFilters<WifisFilters>(emptyWifisFilters);

  const wifisQuery = useQuery({
    queryKey: ["wifis"],
    queryFn: listWifis,
  });
  const networksQuery = useQuery({
    queryKey: ["networks"],
    queryFn: listNetworks,
  });
  // An SSID reaches a site two ways — through the networks mapped to it
  // and through the APs broadcasting it — so the appliance list comes
  // along. `ApplianceRead` already carries `site_id` and `wifi_ids`, so
  // this is one request, no extra endpoint.
  const appliancesQuery = useQuery({
    queryKey: ["appliances"],
    queryFn: listAppliances,
  });
  const sitesQuery = useQuery({
    queryKey: ["sites"],
    queryFn: listSites,
  });

  const wifis = wifisQuery.data ?? [];
  const networks = networksQuery.data ?? [];
  const appliances = appliancesQuery.data ?? [];
  const sites = sitesQuery.data ?? [];

  // The cards read from all four lists — a card rendered before the
  // networks/appliances land would flash "No site" and a 0 network
  // count — so the spinner waits for the whole set.
  const isLoading =
    wifisQuery.isLoading ||
    networksQuery.isLoading ||
    appliancesQuery.isLoading ||
    sitesQuery.isLoading;
  const isError =
    wifisQuery.isError ||
    networksQuery.isError ||
    appliancesQuery.isError ||
    sitesQuery.isError;
  const error =
    wifisQuery.error ??
    networksQuery.error ??
    appliancesQuery.error ??
    sitesQuery.error;
  const refetchAll = () => {
    void wifisQuery.refetch();
    void networksQuery.refetch();
    void appliancesQuery.refetch();
    void sitesQuery.refetch();
  };

  const assignedWifiIds = useMemo(() => {
    const s = new Set<string>();
    for (const n of networks) {
      if (n.wifi_id) s.add(n.wifi_id);
    }
    return s;
  }, [networks]);

  // Sites per SSID, with the origin of each link so the card can say why
  // a site is listed. Union of both paths: a Wifi mapped to networks in
  // two sites, or broadcast by APs in two sites, belongs to both.
  const sitesByWifi = useMemo(() => {
    const siteById = new Map(sites.map((s) => [s.id, s]));
    const acc = new Map<string, Map<string, WifiSiteRef>>();
    const touch = (
      wifiId: string,
      siteId: string,
      origin: "network" | "ap"
    ) => {
      const site = siteById.get(siteId);
      if (!site) return;
      let bySite = acc.get(wifiId);
      if (!bySite) {
        bySite = new Map();
        acc.set(wifiId, bySite);
      }
      const ref = bySite.get(siteId) ?? {
        id: site.id,
        name: site.name,
        viaNetwork: false,
        viaAp: false,
      };
      if (origin === "network") ref.viaNetwork = true;
      else ref.viaAp = true;
      bySite.set(siteId, ref);
    };

    for (const n of networks) {
      if (n.wifi_id) touch(n.wifi_id, n.site_id, "network");
    }
    for (const a of appliances) {
      for (const wifiId of a.wifi_ids) touch(wifiId, a.site_id, "ap");
    }

    const out = new Map<string, WifiSiteRef[]>();
    for (const [wifiId, bySite] of acc) {
      out.set(
        wifiId,
        [...bySite.values()].sort((x, y) =>
          x.name.localeCompare(y.name, undefined, { sensitivity: "base" })
        )
      );
    }
    return out;
  }, [networks, appliances, sites]);

  const filteredWifis = useMemo(() => {
    const q = filters.search.trim().toLowerCase();
    return wifis.filter((w) => {
      if (filters.band) {
        // The `band` column can store a comma-separated list when a
        // single SSID broadcasts on multiple radios (e.g. "2.4 Ghz,
        // 5 Ghz"). Split and trim before matching.
        const bands = (w.band ?? "")
          .split(",")
          .map((b) => b.trim())
          .filter(Boolean);
        if (!bands.includes(filters.band)) return false;
      }
      if (filters.security && w.security !== filters.security) return false;
      const isAssigned = assignedWifiIds.has(w.id);
      if (filters.assigned === "yes" && !isAssigned) return false;
      if (filters.assigned === "no" && isAssigned) return false;

      // An SSID with no network and no AP reaches no site, so it drops
      // out as soon as a site is picked.
      if (
        filters.siteId &&
        !sitesByWifi.get(w.id)?.some((s) => s.id === filters.siteId)
      )
        return false;

      if (q) {
        const matches =
          w.ssid.toLowerCase().includes(q) ||
          (w.description?.toLowerCase().includes(q) ?? false);
        if (!matches) return false;
      }
      return true;
    });
  }, [wifis, filters, assignedWifiIds, sitesByWifi]);

  const totalCount = wifis.length;
  const visibleCount = filteredWifis.length;
  const isFiltered =
    filters.search.trim() !== "" ||
    filters.band !== null ||
    filters.security !== null ||
    filters.assigned !== "all" ||
    filters.siteId !== null;

  const openCreate = () => {
    setEditing(null);
    setModalOpen(true);
  };
  const openEdit = (wifi: Wifi) => {
    setEditing(wifi);
    setModalOpen(true);
  };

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
              Wireless
            </p>
            <h1 className="text-2xl sm:text-3xl md:text-4xl font-semibold tracking-tight flex items-baseline gap-3">
              <span className="bg-gradient-text bg-clip-text text-transparent">
                Wi-Fi
              </span>
              <span className="text-base text-default-400 font-mono tabular-nums">
                {isFiltered
                  ? `${String(visibleCount).padStart(2, "0")} / ${String(totalCount).padStart(2, "0")}`
                  : String(totalCount).padStart(2, "0")}
              </span>
            </h1>
            <p className="text-sm text-default-500 mt-2 leading-relaxed">
              SSID, bands and security profiles linked to your networks.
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
              New Wi-Fi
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
          icon={<WifiIcon size={24} />}
          title="Couldn't load Wi-Fi networks"
          description={(error as Error).message}
          action={{
            label: "Retry",
            icon: <RefreshCw size={14} />,
            onClick: refetchAll,
          }}
        />
      ) : wifis.length === 0 ? (
        <EmptyState
          icon={<WifiIcon size={24} />}
          title="No Wi-Fi networks yet"
          description="Add your first SSID to associate it later with one or more networks."
          action={
            canWrite
              ? {
                  label: "Create your first Wi-Fi",
                  icon: <Plus size={14} />,
                  onClick: openCreate,
                }
              : undefined
          }
        />
      ) : (
        <>
          <WifisFilterBar value={filters} onChange={setFilters} sites={sites} />

          {filteredWifis.length === 0 ? (
            <EmptyState
              icon={<WifiIcon size={24} />}
              title="No Wi-Fi networks match these filters"
              description="Try adjusting your search, or clear the filters to see all SSIDs."
              action={{
                label: "Clear filters",
                icon: <FilterX size={14} />,
                onClick: () => setFilters(emptyWifisFilters),
              }}
            />
          ) : (
            <WifisGrid
              wifis={filteredWifis}
              networks={networks}
              sitesByWifi={sitesByWifi}
              onEdit={openEdit}
            />
          )}
        </>
      )}

      <WifiFormModal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        wifi={editing}
      />
    </div>
  );
}
