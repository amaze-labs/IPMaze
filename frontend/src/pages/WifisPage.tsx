import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button, Spinner } from "@heroui/react";
import { Plus, Wifi as WifiIcon, RefreshCw } from "lucide-react";

import { listWifis } from "@/api/endpoints/wifis";
import { listNetworks } from "@/api/endpoints/networks";
import { Wifi } from "@/api/schemas";
import { WifisGrid } from "@/components/wifis/WifisGrid";
import { WifiFormModal } from "@/components/wifis/WifiFormModal";
import { EmptyState } from "@/components/common/EmptyState";

export function WifisPage() {
  const [editing, setEditing] = useState<Wifi | null>(null);
  const [modalOpen, setModalOpen] = useState(false);

  const wifisQuery = useQuery({
    queryKey: ["wifis"],
    queryFn: listWifis,
  });
  const networksQuery = useQuery({
    queryKey: ["networks"],
    queryFn: listNetworks,
  });

  const wifis = wifisQuery.data ?? [];
  const networks = networksQuery.data ?? [];
  const count = wifis.length;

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
                {String(count).padStart(2, "0")}
              </span>
            </h1>
            <p className="text-sm text-default-500 mt-2 leading-relaxed">
              SSID, bands and security profiles linked to your networks.
            </p>
          </div>

          <Button
            color="primary"
            startContent={<Plus size={16} />}
            className="!rounded-full shadow-glow-sm font-medium w-full sm:w-auto"
            onPress={openCreate}
          >
            New Wi-Fi
          </Button>
        </div>
      </header>

      {wifisQuery.isLoading ? (
        <div className="flex items-center justify-center py-24">
          <Spinner color="primary" size="lg" />
        </div>
      ) : wifisQuery.isError ? (
        <EmptyState
          icon={<WifiIcon size={24} />}
          title="Couldn't load Wi-Fi networks"
          description={(wifisQuery.error as Error).message}
          action={{
            label: "Retry",
            icon: <RefreshCw size={14} />,
            onClick: () => wifisQuery.refetch(),
          }}
        />
      ) : wifis.length === 0 ? (
        <EmptyState
          icon={<WifiIcon size={24} />}
          title="No Wi-Fi networks yet"
          description="Add your first SSID to associate it later with one or more networks."
          action={{
            label: "Create your first Wi-Fi",
            icon: <Plus size={14} />,
            onClick: openCreate,
          }}
        />
      ) : (
        <WifisGrid wifis={wifis} networks={networks} onEdit={openEdit} />
      )}

      <WifiFormModal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        wifi={editing}
      />
    </div>
  );
}
