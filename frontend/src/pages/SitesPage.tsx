import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Spinner } from "@heroui/react";
import { Plus, MapPin, RefreshCw } from "lucide-react";

import { listSites } from "@/api/endpoints/sites";
import { listNetworks } from "@/api/endpoints/networks";
import { listInterfaces } from "@/api/endpoints/interfaces";
import { listHosts } from "@/api/endpoints/hosts";
import { listVips } from "@/api/endpoints/vips";
import { listSiteVpns } from "@/api/endpoints/siteVpns";
import { Site } from "@/api/schemas";
import { SitesGrid } from "@/components/sites/SitesGrid";
import { SiteFormModal } from "@/components/sites/SiteFormModal";
import { EmptyState } from "@/components/common/EmptyState";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { Button } from "@/components/ui/Button";

export function SitesPage() {
  const navigate = useNavigate();
  const { canWrite } = useTenant();
  // Modal is now only for "Create site" — clicking an existing card
  // routes to its detail page, where editing is gated behind the
  // explicit Edit button.
  const [createModalOpen, setCreateModalOpen] = useState(false);

  const sitesQuery = useQuery({
    queryKey: ["sites"],
    queryFn: listSites,
  });
  const networksQuery = useQuery({
    queryKey: ["networks"],
    queryFn: listNetworks,
  });
  const interfacesQuery = useQuery({
    queryKey: ["interfaces"],
    queryFn: listInterfaces,
  });
  const hostsQuery = useQuery({
    queryKey: ["hosts"],
    queryFn: listHosts,
  });
  const vipsQuery = useQuery({
    queryKey: ["vips"],
    queryFn: listVips,
  });
  const siteVpnsQuery = useQuery({
    queryKey: ["site-vpns"],
    queryFn: () => listSiteVpns(),
  });

  const sites = sitesQuery.data ?? [];
  const networks = networksQuery.data ?? [];
  const interfaces = interfacesQuery.data ?? [];
  const hosts = hostsQuery.data ?? [];
  const vips = vipsQuery.data ?? [];
  const siteVpns = siteVpnsQuery.data ?? [];

  const openCreate = () => setCreateModalOpen(true);
  const openDetail = (site: Site) => navigate(`/sites/${site.id}`);

  const count = sites.length;

  return (
    <div className="animate-fade-in">
      {/* Header */}
      <header className="flex flex-col gap-4 pb-5 sm:pb-7">
        <div className="flex items-start sm:items-end justify-between gap-3 sm:gap-4 flex-col sm:flex-row">
          <div>
            <p className="text-[10px] uppercase tracking-[0.22em] text-default-400 font-medium mb-2.5 inline-flex items-center gap-2">
              <span className="relative flex h-1.5 w-1.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-75" />
                <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-primary" />
              </span>
              Network topology
            </p>
            <h1 className="text-2xl sm:text-3xl md:text-4xl font-semibold tracking-tight flex items-baseline gap-3">
              <span className="bg-gradient-text bg-clip-text text-transparent">
                Sites
              </span>
              <span className="text-base text-default-400 font-mono tabular-nums">
                {String(count).padStart(2, "0")}
              </span>
            </h1>
            <p className="text-sm text-default-400 mt-2 leading-relaxed">
              Physical locations where your networks live.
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
              New site
            </Button>
          </ReadOnlyTooltip>
        </div>
      </header>

      {/* Body */}
      {sitesQuery.isLoading ? (
        <div className="flex items-center justify-center py-24">
          <Spinner color="accent" size="lg" />
        </div>
      ) : sitesQuery.isError ? (
        <EmptyState
          icon={<MapPin size={24} />}
          title="Couldn't load sites"
          description={(sitesQuery.error as Error).message}
          action={{
            label: "Retry",
            icon: <RefreshCw size={14} />,
            onClick: () => sitesQuery.refetch(),
          }}
        />
      ) : sites.length === 0 ? (
        <EmptyState
          icon={<MapPin size={24} />}
          title="No sites yet"
          description="Add your first physical location to start mapping your network infrastructure."
          action={
            canWrite
              ? {
                  label: "Create your first site",
                  icon: <Plus size={14} />,
                  onClick: openCreate,
                }
              : undefined
          }
        />
      ) : (
        <SitesGrid
          sites={sites}
          networks={networks}
          interfaces={interfaces}
          hosts={hosts}
          vips={vips}
          siteVpns={siteVpns}
          onEdit={openDetail}
        />
      )}

      <SiteFormModal
        isOpen={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        site={null}
      />
    </div>
  );
}
