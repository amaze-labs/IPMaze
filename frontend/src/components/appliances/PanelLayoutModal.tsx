import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, Plus, RotateCcw, Trash2 } from "lucide-react";

import { ApiError } from "@/api/client";
import { updateAppliance } from "@/api/endpoints/appliances";
import type { ApplianceOverview, PanelBlock } from "@/api/schemas";
import { FrontPanel } from "@/components/appliances/FrontPanel";
import { Segmented } from "@/components/common/Segmented";
import { Button } from "@/components/ui/Button";
import { TextInput, ToggleSwitch } from "@/components/ui/fields";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { numberRanges } from "@/lib/appliances";
import { PRESETS, groupsFor, layoutProblem, presetBlocks, splitBlock, type PresetId } from "@/lib/panelLayout";
import { cn } from "@/lib/utils";

const eyebrow = "text-[10px] font-medium uppercase tracking-[0.18em] text-default-400";

/** Draw an appliance's front panel as blocks of port ranges, with a live
 *  preview that is the detail page's own panel. */
export function PanelLayoutModal({ a, isOpen, onClose }: { a: ApplianceOverview; isOpen: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [blocks, setBlocks] = useState<PanelBlock[]>([]);
  const [preset, setPreset] = useState<PresetId | null>(null);
  const [active, setActive] = useState<number | null>(null);

  // A fresh draft every time it opens: the saved blocks, or the default
  // drawing spelled out as blocks.
  useEffect(() => {
    if (!isOpen) return;
    setBlocks(a.panel_layout?.blocks ?? presetBlocks(a.ports, "default"));
    setPreset(a.panel_layout ? null : "default");
    setActive(null);
  }, [isOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useMutation({
    mutationFn: (layout: { blocks: PanelBlock[] } | null) => updateAppliance(a.id, { panel_layout: layout }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["appliances"] });
      queryClient.invalidateQueries({ queryKey: ["appliance", a.id] });
      onClose();
    },
  });

  const problem = layoutProblem(blocks);
  const draft = { blocks };
  const { unplaced } = groupsFor(a.ports, problem ? null : draft);
  const twoRowPanel = blocks.some((b) => b.rows === 2);

  const patch = (i: number, p: Partial<PanelBlock>) => {
    setPreset(null);
    setBlocks((bs) =>
      bs.map((b, k) => {
        if (k !== i) return b;
        const next = { ...b, ...p };
        // align is a one-row setting; the server refuses it otherwise.
        if (next.rows === 2) next.align = null;
        else if (p.rows === 1 && next.align === null && next.first === next.last) next.align = "middle";
        return next;
      })
    );
  };
  const num = (v: string) => (v.trim() === "" ? NaN : Number(v));
  const addBlock = () => {
    setPreset(null);
    const top = Math.max(-1, ...blocks.map((b) => b.last));
    const free = a.ports.map((p) => p.number).filter((n) => n > top).sort((x, y) => x - y);
    const first = free[0] ?? top + 1;
    setBlocks((bs) => [
      ...bs.map((b, k) => (k === bs.length - 1 ? { ...b, gap_after: true } : b)),
      { first, last: free[free.length - 1] ?? first, rows: twoRowPanel ? 2 : 1, order: "columns", align: null, gap_after: false },
    ]);
    setActive(blocks.length);
  };
  const error = save.error instanceof ApiError ? save.error.message : save.error ? (save.error as Error).message : null;

  return (
    <Modal isOpen={isOpen} onOpenChange={(o) => !o && onClose()} size="5xl" aria-label="Front panel layout">
      {(close) => (
        <>
          <ModalHeader>
            <div className="flex flex-col gap-0.5">
              <span className="text-lg font-semibold">Front panel layout</span>
              <span className="text-[13px] font-normal text-default-400">
                {a.name} · {a.ports.length} ports
              </span>
            </div>
          </ModalHeader>
          <ModalBody className="flex flex-col gap-5">
            <section className="flex flex-col gap-2.5 rounded-[18px] border border-foreground/[0.06] bg-background/60 p-4">
              <div className="flex items-center gap-2">
                <h3 className={eyebrow}>Preview</h3>
                {problem ? (
                  <span className="ml-auto inline-flex items-center gap-1.5 text-xs text-warning">
                    <AlertTriangle size={13} aria-hidden />
                    {problem}
                  </span>
                ) : (
                  <span className={cn("ml-auto inline-flex items-center gap-1.5 text-xs", unplaced.length ? "text-warning" : "text-success")}>
                    {unplaced.length ? <AlertTriangle size={13} aria-hidden /> : <Check size={13} aria-hidden />}
                    {a.ports.length - unplaced.length} of {a.ports.length} ports placed
                  </span>
                )}
              </div>
              <FrontPanel
                appliance={a}
                layout={problem ? null : draft}
                onSplit={(i, after) => {
                  setPreset(null);
                  setBlocks((bs) => splitBlock(bs, i, after));
                }}
              />
              <p className="text-xs text-default-400">
                {unplaced.length > 0 && !problem
                  ? `Not in any block, drawn at the end: ${numberRanges(unplaced.map((p) => p.number))}. `
                  : ""}
                Point between two columns and click + to start a new block there.
              </p>
            </section>

            <section>
              <h3 className={`${eyebrow} mb-2`}>Start from</h3>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={preset === p.id}
                    onClick={() => {
                      setPreset(p.id);
                      setBlocks(presetBlocks(a.ports, p.id));
                      setActive(null);
                    }}
                    className={cn(
                      "flex flex-col gap-0.5 rounded-[14px] border px-3 py-2.5 text-left text-[13px]",
                      preset === p.id ? "border-primary/60 bg-primary/10" : "border-foreground/[0.08] hover:border-foreground/20"
                    )}
                  >
                    <span className="font-medium">{p.label}</span>
                    <span className="text-[11px] text-default-400">{p.hint}</span>
                  </button>
                ))}
              </div>
            </section>

            <section>
              <div className="mb-2 flex items-center gap-2">
                <h3 className={eyebrow}>Blocks, left to right</h3>
                <Button size="sm" variant="ghost" className="ml-auto text-primary-300" startContent={<Plus size={13} />} onPress={addBlock}>
                  Add block
                </Button>
              </div>
              <ol className="overflow-hidden rounded-2xl border border-foreground/[0.06]">
                {blocks.map((b, i) => {
                  const single = b.first === b.last;
                  return (
                    <li
                      key={i}
                      onFocusCapture={() => setActive(i)}
                      className={cn(
                        "flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-foreground/[0.06] px-3.5 py-2.5 text-[12.5px] first:border-t-0",
                        active === i && "bg-primary/[0.06]"
                      )}
                    >
                      <span className="w-5 font-mono text-default-400">{i + 1}</span>
                      <span className="flex items-center gap-1.5">
                        <TextInput
                          aria-label={`Block ${i + 1} first port`}
                          size="sm"
                          inputMode="numeric"
                          value={Number.isNaN(b.first) ? "" : String(b.first)}
                          onValueChange={(v) => patch(i, { first: num(v) })}
                          className="w-[72px]"
                        />
                        <span className="text-default-400">–</span>
                        <TextInput
                          aria-label={`Block ${i + 1} last port`}
                          size="sm"
                          inputMode="numeric"
                          value={Number.isNaN(b.last) ? "" : String(b.last)}
                          onValueChange={(v) => patch(i, { last: num(v) })}
                          className="w-[72px]"
                        />
                      </span>
                      <Segmented
                        size="sm"
                        label={`Block ${i + 1} rows`}
                        value={String(b.rows) as "1" | "2"}
                        onChange={(v) => patch(i, { rows: Number(v) as 1 | 2 })}
                        options={[
                          { id: "1", label: "1 row" },
                          { id: "2", label: "2 rows" },
                        ]}
                      />
                      {b.rows === 1 ? (
                        <Segmented
                          size="sm"
                          label={`Block ${i + 1} sits`}
                          value={b.align ?? "top"}
                          onChange={(v) => patch(i, { align: v })}
                          options={[
                            { id: "top", label: "Top" },
                            { id: "middle", label: "Middle" },
                            { id: "bottom", label: "Bottom" },
                          ]}
                        />
                      ) : single ? null : (
                        <Segmented
                          size="sm"
                          label={`Block ${i + 1} numbering`}
                          value={b.order}
                          onChange={(v) => patch(i, { order: v })}
                          options={[
                            { id: "columns", label: "1 over 2" },
                            { id: "rows", label: "1 → N" },
                          ]}
                        />
                      )}
                      <span className="ml-auto flex items-center gap-3">
                        {i < blocks.length - 1 && (
                          <ToggleSwitch size="sm" isSelected={b.gap_after} onValueChange={(v) => patch(i, { gap_after: v })}>
                            <span className="text-xs text-default-500">Gap after</span>
                          </ToggleSwitch>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          isIconOnly
                          aria-label={`Remove block ${i + 1}`}
                          className="text-default-400"
                          onPress={() => {
                            setPreset(null);
                            setBlocks((bs) => bs.filter((_, k) => k !== i));
                            setActive(null);
                          }}
                        >
                          <Trash2 size={13} />
                        </Button>
                      </span>
                    </li>
                  );
                })}
                {blocks.length === 0 && <li className="px-3.5 py-3 text-[13px] text-default-400">No block: add one, or start from a preset.</li>}
              </ol>
              <p className="mt-2 text-xs text-default-400">
                Ranges are the port numbers the appliance already has, so adding or renumbering ports keeps the drawing. A
                management port (role MGMT) gets a block of its own, one row, in the middle.
              </p>
            </section>
            {error && <p className="text-sm text-danger">{error}</p>}
          </ModalBody>
          <ModalFooter>
            <Button
              variant="outline"
              startContent={<RotateCcw size={14} />}
              isDisabled={!a.panel_layout || save.isPending}
              onPress={() => save.mutate(null)}
              className="mr-auto"
            >
              Reset<span className="max-sm:hidden"> to default</span>
            </Button>
            <Button variant="outline" onPress={close}>
              Cancel
            </Button>
            <Button variant="primary" isDisabled={!!problem} isLoading={save.isPending} onPress={() => save.mutate(draft)}>
              Save layout
            </Button>
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
