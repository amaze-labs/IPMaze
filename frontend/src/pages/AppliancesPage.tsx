import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button, Spinner } from "@heroui/react";
import { Plus, Router, RefreshCw } from "lucide-react";

import { listAppliances } from "@/api/endpoints/appliances";
import { listSites } from "@/api/endpoints/sites";
import { listNetworks } from "@/api/endpoints/networks";
import { listWifis } from "@/api/endpoints/wifis";
import { NetworkAppliance } from "@/api/schemas";
import { AppliancesTable } from "@/components/appliances/AppliancesTable";
import { ApplianceFormModal } from "@/components/appliances/ApplianceFormModal";
import { EmptyState } from "@/components/common/EmptyState";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";

export function AppliancesPage() {
  const { canWrite } = useTenant();
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [editing, setEditing] = useState<NetworkAppliance | null>(null);

  const appliancesQuery = useQuery({
    queryKey: ["appliances"],
    queryFn: listAppliances,
  });
  const sitesQuery = useQuery({ queryKey: ["sites"], queryFn: listSites });
  const networksQuery = useQuery({
    queryKey: ["networks"],
    queryFn: listNetworks,
  });
  const wifisQuery = useQuery({ queryKey: ["wifis"], queryFn: listWifis });

  const appliances = appliancesQuery.data ?? [];
  const sites = sitesQuery.data ?? [];
  const networks = networksQuery.data ?? [];
  const wifis = wifisQuery.data ?? [];

  const isLoading =
    appliancesQuery.isLoading ||
    sitesQuery.isLoading ||
    networksQuery.isLoading ||
    wifisQuery.isLoading;
  const isError = appliancesQuery.isError;
  const error = appliancesQuery.error;

  const totalCount = appliances.length;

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
                Appliances
              </span>
              <span className="text-base text-default-400 font-mono tabular-nums">
                {String(totalCount).padStart(2, "0")}
              </span>
            </h1>
            <p className="text-sm text-default-500 mt-2 leading-relaxed">
              Routers, switches and access points, with their ports and cabling.
            </p>
          </div>

          <ReadOnlyTooltip show={!canWrite}>
            <Button
              color="primary"
              startContent={<Plus size={16} />}
              className="!rounded-full shadow-glow-sm font-medium w-full sm:w-auto"
              isDisabled={!canWrite}
              onPress={() => setCreateModalOpen(true)}
            >
              New appliance
            </Button>
          </ReadOnlyTooltip>
        </div>
      </header>

      {isLoading ? (
        <div className="flex items-center justify-center py-24">
          <Spinner color="primary" size="lg" />
        </div>
      ) : isError ? (
        <EmptyState
          icon={<Router size={24} />}
          title="Couldn't load appliances"
          description={(error as Error).message}
          action={{
            label: "Retry",
            icon: <RefreshCw size={14} />,
            onClick: () => appliancesQuery.refetch(),
          }}
        />
      ) : appliances.length === 0 ? (
        <EmptyState
          icon={<Router size={24} />}
          title="No appliances yet"
          description="Add your first router, switch or access point to map out the physical network."
          action={
            canWrite
              ? {
                  label: "Create your first appliance",
                  icon: <Plus size={14} />,
                  onClick: () => setCreateModalOpen(true),
                }
              : undefined
          }
        />
      ) : (
        <AppliancesTable
          appliances={appliances}
          sites={sites}
          onEdit={setEditing}
        />
      )}

      {/* Create flow */}
      <ApplianceFormModal
        isOpen={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        appliance={null}
        sites={sites}
        networks={networks}
        wifis={wifis}
      />

      {/* Inline-edit flow */}
      <ApplianceFormModal
        isOpen={!!editing}
        onClose={() => setEditing(null)}
        appliance={editing}
        sites={sites}
        networks={networks}
        wifis={wifis}
      />
    </div>
  );
}
