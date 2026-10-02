import { useEffect, useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, Plus, RotateCcw, Trash2 } from "lucide-react";

import { ApiError } from "@/api/client";
import { updateAppliancePanel } from "@/api/endpoints/appliances";
import {
  PORT_MEDIA,
  PORT_SPEEDS,
  type ApplianceOverview,
  type OverviewPort,
  type PanelBlock,
  type PortMedia,
  type PortSpeed,
} from "@/api/schemas";
import { FrontPanel } from "@/components/appliances/FrontPanel";
import { invalidateWiring } from "@/components/bonds/wiring";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { Segmented } from "@/components/common/Segmented";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem, TextInput, ToggleSwitch } from "@/components/ui/fields";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { numberRanges, peerLabel } from "@/lib/appliances";
import {
  PANEL_PORTS_MAX,
  PRESETS,
  layoutProblem,
  panelPlan,
  presetBlocks,
  splitBlock,
  type PresetId,
} from "@/lib/panelLayout";
import { isIntrinsicUplink, portName } from "@/lib/ports";
import { cn, plural } from "@/lib/utils";
import { eyebrow } from "@/components/common/Section";

interface Defaults {
  speed: string;
  media: string;
  poe: boolean;
}

/** What most of the appliance's ports already are: the natural default for
 *  the ones a block adds. Blank on an empty appliance. */
function commonDefaults(a: ApplianceOverview): Defaults {
  const counts = new Map<string, number>();
  for (const p of a.ports) {
    if (p.role !== "access") continue;
    const k = JSON.stringify([p.speed ?? "", p.media ?? "", p.poe]);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const best = [...counts.entries()].sort((x, y) => y[1] - x[1])[0]?.[0];
  if (!best) return { speed: "", media: "", poe: false };
  const [speed, media, poe] = JSON.parse(best) as [string, string, boolean];
  return { speed, media, poe };
}

/** How many ports to start a fresh appliance's presets from. */
const START_COUNT: Record<ApplianceOverview["kind"], string> = { switch: "24", router: "5", ap: "0" };

/** The appliance's ports ARE its front panel (#177): blocks of port ranges,
 *  left to right, with a live preview that is the detail page's own panel.
 *  Saving creates every number inside a block that has no port yet and
 *  deletes every port outside every block (behind a confirm), in one
 *  transaction server-side. */
/** True while the FrontPanel inside `host` (its own scroller is the first
 *  child) has more ports to the right than the modal shows. FrontPanel stays
 *  untouched: the modal measures it from the outside. */
function useMoreToTheRight(host: HTMLElement | null) {
  const [more, setMore] = useState(false);
  useEffect(() => {
    const el = host?.firstElementChild as HTMLElement | null | undefined;
    if (!el) {
      setMore(false);
      return;
    }
    const update = () => setMore(el.scrollWidth - el.clientWidth - el.scrollLeft > 1);
    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => {
      el.removeEventListener("scroll", update);
      ro.disconnect();
    };
  }, [host]);
  return more;
}

export function PanelLayoutModal({ a, isOpen, onClose }: { a: ApplianceOverview; isOpen: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [blocks, setBlocks] = useState<PanelBlock[]>([]);
  const [preset, setPreset] = useState<PresetId | null>(null);
  const [active, setActive] = useState<number | null>(null);
  const [defaults, setDefaults] = useState<Defaults>({ speed: "", media: "", poe: false });
  const [count, setCount] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);

  // Ports the layout owns: everything but an AP's built-in uplink.
  const empty = !a.ports.some((p) => !isIntrinsicUplink(p, a.kind));

  // A fresh draft every time it opens: the saved blocks, or the default
  // drawing spelled out as blocks (nothing at all on an empty appliance).
  useEffect(() => {
    if (!isOpen) return;
    setBlocks(a.panel_layout?.blocks ?? presetBlocks(a.ports, "default"));
    setPreset(a.panel_layout || empty ? null : "default");
    setActive(null);
    setDefaults(commonDefaults(a));
    setCount(START_COUNT[a.kind]);
    setConfirmOpen(false);
  }, [isOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  // A port a block would create, as the preview draws it.
  const virtual = (n: number): OverviewPort => ({
    id: `new-${n}`,
    appliance_id: a.id,
    number: n,
    label: null,
    speed: (defaults.speed || null) as PortSpeed | null,
    media: (defaults.media || null) as PortMedia | null,
    poe: defaults.poe,
    role: "access",
    bond_id: null,
    created_at: "",
    updated_at: "",
    peer: null,
  });

  const problem = layoutProblem(blocks);
  const plan = useMemo(() => (problem ? null : panelPlan(a.ports, blocks, a.kind)), [problem, a.ports, blocks, a.kind]);
  const draftPorts = plan ? [...plan.kept, ...plan.added.map(virtual)] : a.ports;
  const newIds = new Set(plan?.added.map((n) => `new-${n}`) ?? []);
  const removed = plan?.removed ?? [];
  const twoRowPanel = blocks.some((b) => b.rows === 2);

  // Presets lay out the draft's ports; an empty appliance has none yet, so
  // they lay out 1..N with N picked here.
  const countN = /^\d+$/.test(count.trim()) ? Number(count) : NaN;
  const countOk = !empty || (countN >= 0 && countN <= PANEL_PORTS_MAX);
  const presetSource = (): OverviewPort[] =>
    empty ? [...a.ports, ...Array.from({ length: countOk ? countN : 0 }, (_, i) => virtual(i + 1))] : draftPorts;

  const save = useMutation({
    mutationFn: (layout: { blocks: PanelBlock[] } | null) =>
      updateAppliancePanel(a.id, {
        panel_layout: layout,
        port_defaults: {
          speed: (defaults.speed || null) as PortSpeed | null,
          media: (defaults.media || null) as PortMedia | null,
          poe: defaults.poe,
        },
      }),
    onSuccess: () => {
      // Ports come and go with their cables and bond memberships.
      invalidateWiring(queryClient);
      setConfirmOpen(false);
      onClose();
    },
  });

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
    const top = Math.max(0, ...blocks.map((b) => b.last));
    // Ports no block holds yet come first; past them, a fresh run of new ones.
    const free = a.ports
      .map((p) => p.number)
      .filter((n) => n > top || (blocks.length === 0 && n >= 0))
      .sort((x, y) => x - y);
    const first = free[0] ?? (blocks.length ? top + 1 : 1);
    const last = free.length ? free[free.length - 1] : first + (a.kind === "ap" ? 3 : 7);
    setBlocks((bs) => [
      ...bs.map((b, k) => (k === bs.length - 1 ? { ...b, gap_after: true } : b)),
      { first, last, rows: twoRowPanel ? 2 : 1, order: "columns", align: null, gap_after: false },
    ]);
    setActive(blocks.length);
  };
  const error = save.error instanceof ApiError ? save.error.message : save.error ? (save.error as Error).message : null;

  // "Port 23 is cabled to host-a · eth1 and will be disconnected."
  const consequence = (p: OverviewPort) => {
    const bond = p.bond_id ? (a.bonds.find((b) => b.id === p.bond_id)?.name ?? "its bond") : null;
    const name = portName(p, a.kind, { withLabel: true });
    if (p.peer && bond) return `${name} is cabled to ${peerLabel(p.peer)} and will be disconnected; it leaves bond ${bond}.`;
    if (p.peer) return `${name} is cabled to ${peerLabel(p.peer)} and will be disconnected.`;
    if (bond) return `${name} is in bond ${bond} and leaves it.`;
    return null;
  };
  const flagged = removed.map((p) => [p, consequence(p)] as const).filter(([, c]) => c !== null);

  const status = (() => {
    // A fresh appliance: the preview already says what to do.
    if (blocks.length === 0 && draftPorts.length === 0) return null;
    if (problem)
      return (
        <span className="ml-auto inline-flex items-center gap-1.5 text-xs text-warning">
          <AlertTriangle size={13} aria-hidden />
          {problem}
        </span>
      );
    const parts = [plural(draftPorts.length, "port")];
    if (plan!.added.length) parts.push(`${plan!.added.length} new`);
    if (removed.length) parts.push(`${removed.length} removed`);
    return (
      <span className={cn("ml-auto inline-flex items-center gap-1.5 text-xs", removed.length ? "text-warning" : "text-success")}>
        {removed.length ? <AlertTriangle size={13} aria-hidden /> : <Check size={13} aria-hidden />}
        {parts.join(" · ")}
      </span>
    );
  })();

  const [previewHost, setPreviewHost] = useState<HTMLDivElement | null>(null);
  const moreRight = useMoreToTheRight(previewHost);

  return (
    <>
      <Modal isOpen={isOpen} onOpenChange={(o) => !o && onClose()} size="5xl" aria-label="Front panel layout">
        {(close) => (
          <>
            <ModalHeader>
              <div className="flex flex-col gap-0.5">
                <span className="text-lg font-semibold">Front panel layout</span>
                <span className="text-[13px] font-normal text-default-400">
                  {a.name} · {a.ports.length ? plural(a.ports.length, "port") : "no ports yet"}
                </span>
              </div>
            </ModalHeader>
            <ModalBody className="flex flex-col gap-5">
              <section className="flex flex-col gap-2.5 rounded-[18px] border border-foreground/[0.06] bg-background/60 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className={eyebrow}>Preview</h3>
                  {status}
                </div>
                {draftPorts.length === 0 ? (
                  <p className="text-sm text-default-400">
                    No ports yet. Pick how many and a starting point below, or add a block: its range becomes the ports.
                  </p>
                ) : (
                  <div className="flex flex-col gap-1">
                    {/* On a phone the panel is wider than the sheet: fade its
                        right edge and say it scrolls, while it does. */}
                    <div
                      ref={setPreviewHost}
                      className={cn(
                        moreRight &&
                          "max-sm:[mask-image:linear-gradient(to_right,black_calc(100%_-_40px),transparent)]"
                      )}
                    >
                      <FrontPanel
                        appliance={{ ...a, ports: draftPorts }}
                        layout={problem ? null : { blocks }}
                        newIds={newIds}
                        onSplit={(i, after) => {
                          setPreset(null);
                          setBlocks((bs) => splitBlock(bs, i, after));
                        }}
                      />
                    </div>
                    {moreRight && (
                      <p aria-hidden className="self-end text-[11px] text-default-400 sm:hidden">
                        scroll →
                      </p>
                    )}
                  </div>
                )}
                <p className="text-xs text-default-400">
                  {removed.length > 0 && (
                    <span className="text-warning">
                      Not in any block, deleted on save: <span className="font-mono">{numberRanges(removed.map((p) => p.number))}</span>.{" "}
                    </span>
                  )}
                  {newIds.size > 0 && "Dashed ports are new: they are created on save. "}
                  {draftPorts.length > 0 && "Point between two columns and click + to start a new block there."}
                </p>
              </section>

              <section>
                <div className="mb-2 flex flex-wrap items-end gap-x-3 gap-y-2">
                  <h3 className={eyebrow}>Start from</h3>
                  {empty && (
                    <label className="ml-auto flex items-center gap-2 text-xs text-default-500">
                      {a.kind === "ap" ? "Client ports" : "Ports"}
                      <TextInput
                        aria-label={a.kind === "ap" ? "Client ports" : "Number of ports"}
                        size="sm"
                        inputMode="numeric"
                        value={count}
                        onValueChange={setCount}
                        isInvalid={!countOk}
                        className="w-[80px]"
                      />
                    </label>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      aria-pressed={preset === p.id}
                      disabled={!countOk}
                      onClick={() => {
                        setPreset(p.id);
                        setBlocks(presetBlocks(presetSource(), p.id));
                        setActive(null);
                      }}
                      className={cn(
                        "flex flex-col gap-0.5 rounded-[14px] border px-3 py-2.5 text-left text-[13px] disabled:opacity-50",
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
                  The ranges are the appliance's ports: a number inside a block gets a port on save, a port outside every block is
                  deleted. A management port (role MGMT) gets a block of its own, one row, in the middle.
                </p>
              </section>

              <section>
                <h3 className={`${eyebrow} mb-2`}>New ports</h3>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <SelectInput
                    aria-label="New ports' speed"
                    placeholder="Speed"
                    value={defaults.speed || null}
                    onChange={(k) => setDefaults((d) => ({ ...d, speed: k == null ? "" : String(k) }))}
                    isClearable
                  >
                    {PORT_SPEEDS.map((s) => (
                      <SelectItem key={s} id={s} textValue={s} />
                    ))}
                  </SelectInput>
                  <SelectInput
                    aria-label="New ports' media"
                    placeholder="Media"
                    value={defaults.media || null}
                    onChange={(k) => setDefaults((d) => ({ ...d, media: k == null ? "" : String(k) }))}
                    isClearable
                  >
                    {PORT_MEDIA.map((m) => (
                      <SelectItem key={m} id={m} textValue={m} />
                    ))}
                  </SelectInput>
                  <div className="flex h-10 items-center rounded-xl border border-foreground/[0.08] bg-foreground/[0.03] px-3">
                    <ToggleSwitch size="sm" isSelected={defaults.poe} onValueChange={(v) => setDefaults((d) => ({ ...d, poe: v }))} aria-label="New ports' PoE">
                      <span className="text-xs text-default-500">PoE</span>
                    </ToggleSwitch>
                  </div>
                </div>
                <p className="mt-2 text-xs text-default-400">
                  {plan?.added.length
                    ? `Applied to the ${plural(plan.added.length, "port")} this save creates (${numberRanges(plan.added)}).`
                    : "Applied to every port a block adds."}{" "}
                  Each port stays editable afterwards, from Edit.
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
                {/* One flex item, so the button's gap doesn't add to the space. */}
                <span>
                  Reset<span className="max-sm:hidden"> to default</span>
                </span>
              </Button>
              <Button variant="outline" onPress={close}>
                Cancel
              </Button>
              <Button
                variant="primary"
                isDisabled={!!problem}
                isLoading={save.isPending && !confirmOpen}
                onPress={() => (removed.length ? setConfirmOpen(true) : save.mutate({ blocks }))}
              >
                Save layout
              </Button>
            </ModalFooter>
          </>
        )}
      </Modal>

      <ConfirmDialog
        isOpen={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={() => save.mutate({ blocks })}
        title={`Delete ${plural(removed.length, "port")}?`}
        description={
          <div className="flex flex-col gap-2.5">
            <p>
              Outside every block, so this save deletes{" "}
              <span className="font-mono text-foreground">{numberRanges(removed.map((p) => p.number))}</span>.
            </p>
            {flagged.length > 0 && (
              <ul className="flex flex-col gap-1.5">
                {flagged.map(([p, text]) => (
                  <li key={p.id} className="flex gap-2 text-foreground">
                    <AlertTriangle size={13} aria-hidden className="mt-0.5 shrink-0 text-warning" />
                    <span>{text}</span>
                  </li>
                ))}
              </ul>
            )}
            {error && <p className="text-danger">{error}</p>}
          </div>
        }
        confirmLabel="Save and delete"
        cancelLabel="Back"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={save.isPending}
      />
    </>
  );
}
