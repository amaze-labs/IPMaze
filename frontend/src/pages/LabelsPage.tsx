import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Spinner } from "@heroui/react";
import { RefreshCw, Tag, Trash2 } from "lucide-react";

import { deleteLabel, listLabels } from "@/api/endpoints/labels";
import { listHostsOverview } from "@/api/endpoints/hosts";
import { listSites } from "@/api/endpoints/sites";
import type { HostOverview, Label } from "@/api/schemas";
import { useTenant } from "@/auth/TenantContext";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { EmptyState } from "@/components/common/EmptyState";
import { useFullBleedLayout } from "@/components/layout/PageLayoutContext";
import { LabelFormModal } from "@/components/labels/LabelFormModal";
import LabelDetailPane from "@/components/labels/split/LabelDetailPane";
import { LabelListPane } from "@/components/labels/split/LabelListPane";
import { hostCounts } from "@/lib/labelStats";

const NO_LABELS: Label[] = [];
const NO_ROWS: HostOverview[] = [];

/**
 * Labels split view: the labels on the left, the selected one on the right.
 * The selection IS the route (`/labels/:labelId`). A label stores only a
 * name and a description; every number comes from the hosts overview.
 */
export function LabelsPage() {
  useFullBleedLayout();
  const { labelId = null } = useParams<{ labelId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const searchRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");

  const labelsQ = useQuery({ queryKey: ["labels"], queryFn: listLabels });
  const rowsQ = useQuery({ queryKey: ["hosts", "overview"], queryFn: listHostsOverview });
  const sitesQ = useQuery({ queryKey: ["sites"], queryFn: listSites });
  const labels = labelsQ.data ?? NO_LABELS;
  const rows = rowsQ.data ?? NO_ROWS;

  const siteNames = useMemo(() => new Map((sitesQ.data ?? []).map((s) => [s.id, s.name])), [sitesQ.data]);
  const siteName = useCallback((id: string) => siteNames.get(id), [siteNames]);
  const counts = useMemo(() => hostCounts(rows), [rows]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const matches = (l: Label) =>
      !q ||
      l.name.toLowerCase().includes(q) ||
      (l.description ?? "").toLowerCase().includes(q) ||
      rows.some((r) => r.hostname.toLowerCase().includes(q) && r.labels.some((x) => x.id === l.id));
    return labels
      .filter(matches)
      .sort(
        (a, b) =>
          (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0) ||
          a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
      );
  }, [labels, rows, counts, search]);

  const selected = labels.find((l) => l.id === labelId);
  const notFound = !!labelId && labelsQ.isSuccess && !selected;

  // The editor gets a SNAPSHOT taken on Edit: a refetch would reset the form.
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Label | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  useEffect(() => setDeleteOpen(false), [labelId]);

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => deleteLabel(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["labels"] });
      // Hosts carrying it lose the chip.
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      setDeleteOpen(false);
      navigate("/labels");
    },
  });

  // "/" focuses the search, Esc clears it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      if (el?.closest('[role="dialog"], [role="alertdialog"]')) return;
      const typing =
        el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el as HTMLElement | null)?.isContentEditable;
      if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        // Capture phase + stop: the app-wide "/" palette must not open too.
        e.preventDefault();
        e.stopPropagation();
        searchRef.current?.focus();
      } else if (e.key === "Escape" && el === searchRef.current) {
        setSearch("");
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const openCreate = () => {
    setEditing(null);
    setFormOpen(true);
  };

  if (labelsQ.isLoading || rowsQ.isLoading) {
    return (
      <div className="flex flex-1 items-center justify-center py-24">
        <Spinner color="accent" size="lg" />
      </div>
    );
  }
  if (labelsQ.isError || rowsQ.isError) {
    const err = (labelsQ.error ?? rowsQ.error) as Error;
    return (
      <EmptyState
        icon={<Tag size={24} />}
        title="Couldn't load the labels"
        description={err.message}
        action={{
          label: "Retry",
          icon: <RefreshCw size={14} />,
          onClick: () => {
            void labelsQ.refetch();
            void rowsQ.refetch();
          },
        }}
      />
    );
  }

  const detailOnPhone = !!labelId;
  return (
    // md+: the shell's full-bleed column is the viewport, so each pane
    // scrolls on its own. Phones: one pane at a time, on the page scroll.
    <div className="flex min-h-0 w-full flex-1">
      <div className={detailOnPhone ? "hidden md:flex md:min-h-0 md:flex-col" : "flex w-full flex-col md:w-auto md:min-h-0"}>
        <LabelListPane
          labels={shown}
          counts={counts}
          totalHosts={rows.length}
          selectedId={labelId}
          search={search}
          onSearch={setSearch}
          searchRef={searchRef}
          canWrite={canWrite}
          onCreate={openCreate}
        />
      </div>
      <div
        className={
          detailOnPhone
            ? "flex min-w-0 flex-1 flex-col md:min-h-0"
            : "hidden md:flex md:min-h-0 md:min-w-0 md:flex-1 md:flex-col"
        }
      >
        <LabelDetailPane
          label={selected}
          notFound={notFound}
          rows={rows}
          siteName={siteName}
          labelCount={labels.length}
          canWrite={canWrite}
          onEdit={() => {
            setEditing(selected ?? null);
            setFormOpen(true);
          }}
          onDelete={() => setDeleteOpen(true)}
          onBack={() => navigate("/labels")}
        />
      </div>

      <LabelFormModal
        isOpen={formOpen}
        onClose={() => setFormOpen(false)}
        label={editing}
        onCreated={(l) => navigate(`/labels/${l.id}`)}
        onDeleted={() => navigate("/labels")}
      />
      <ConfirmDialog
        isOpen={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={() => selected && deleteMutation.mutate(selected.id)}
        title={`Delete "${selected?.name ?? ""}"?`}
        description={
          <>
            Hosts currently using this label will be <span className="font-medium text-foreground">unlabelled</span> but
            not deleted. This action cannot be undone.
          </>
        }
        confirmLabel="Delete label"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMutation.isPending}
      />
    </div>
  );
}
