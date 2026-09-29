import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Spinner } from "@heroui/react";
import { Plus, Tag, RefreshCw } from "lucide-react";

import { listLabels } from "@/api/endpoints/labels";
import { listHosts } from "@/api/endpoints/hosts";
import { Label } from "@/api/schemas";
import { LabelsGrid } from "@/components/labels/LabelsGrid";
import { LabelFormModal } from "@/components/labels/LabelFormModal";
import { EmptyState } from "@/components/common/EmptyState";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { Button } from "@/components/ui/Button";

export function LabelsPage() {
  const { canWrite } = useTenant();
  const [editing, setEditing] = useState<Label | null>(null);
  const [modalOpen, setModalOpen] = useState(false);

  const labelsQuery = useQuery({
    queryKey: ["labels"],
    queryFn: listLabels,
  });
  const hostsQuery = useQuery({
    queryKey: ["hosts"],
    queryFn: listHosts,
  });

  const labels = labelsQuery.data ?? [];
  const hosts = hostsQuery.data ?? [];

  const openCreate = () => {
    setEditing(null);
    setModalOpen(true);
  };
  const openEdit = (label: Label) => {
    setEditing(label);
    setModalOpen(true);
  };

  const count = labels.length;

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
              Categorization
            </p>
            <h1 className="text-2xl sm:text-3xl md:text-4xl font-semibold tracking-tight flex items-baseline gap-3">
              <span className="bg-gradient-text bg-clip-text text-transparent">
                Labels
              </span>
              <span className="text-base text-default-400 font-mono tabular-nums">
                {String(count).padStart(2, "0")}
              </span>
            </h1>
            <p className="text-sm text-default-500 mt-2 leading-relaxed">
              Tags to group and categorize your hosts.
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
              New label
            </Button>
          </ReadOnlyTooltip>
        </div>
      </header>

      {labelsQuery.isLoading ? (
        <div className="flex items-center justify-center py-24">
          <Spinner color="accent" size="lg" />
        </div>
      ) : labelsQuery.isError ? (
        <EmptyState
          icon={<Tag size={24} />}
          title="Couldn't load labels"
          description={(labelsQuery.error as Error).message}
          action={{
            label: "Retry",
            icon: <RefreshCw size={14} />,
            onClick: () => labelsQuery.refetch(),
          }}
        />
      ) : labels.length === 0 ? (
        <EmptyState
          icon={<Tag size={24} />}
          title="No labels yet"
          description="Create labels to categorize and quickly identify your hosts. Labels are reusable across your infrastructure."
          action={
            canWrite
              ? {
                  label: "Create your first label",
                  icon: <Plus size={14} />,
                  onClick: openCreate,
                }
              : undefined
          }
        />
      ) : (
        <LabelsGrid labels={labels} hosts={hosts} onEdit={openEdit} />
      )}

      <LabelFormModal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        label={editing}
      />
    </div>
  );
}
