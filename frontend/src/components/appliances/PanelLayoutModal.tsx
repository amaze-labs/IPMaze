import { useEffect, useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, Plus, RotateCcw, Trash2 } from "lucide-react";

import { updateAppliancePanel } from "@/api/endpoints/appliances";
import {
  PORT_MEDIA,
  PORT_MEDIA_TYPICAL_SPEED,
  portPoeAllowed,
  portSpeedsFor,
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

/** A block of the draft, with the speed / media / PoE of the ports IT
 *  creates (#192). The defaults never reach the saved layout: they go out as
 *  `range_defaults`, the layout stays a drawing. */
type DraftBlock = PanelBlock & { defaults: Defaults };

const BLANK: Defaults = { speed: "", media: "", poe: false };

/** What most of these ports already are: the natural default for the ones a
 *  block adds. Null when none is an access port. */
function commonDefaults(ports: OverviewPort[]): Defaults | null {
  const counts = new Map<string, number>();
  for (const p of ports) {
    if (p.role !== "access") continue;
    const k = JSON.stringify([p.speed ?? "", p.media ?? "", p.poe]);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const best = [...counts.entries()].sort((x, y) => y[1] - x[1])[0]?.[0];
  if (!best) return null;
  const [speed, media, poe] = JSON.parse(best) as [string, string, boolean];
  return { speed, media, poe };
}

const holds = (b: PanelBlock, n: number) => n >= b.first && n <= b.last;

/** A block's starting defaults: what the ports already inside its range are,
 *  else what the draft block it replaces had (a preset, a re-open), else
 *  `fallback`. A preset also keeps that block's "2 over 1" (#193): the
 *  switch numbers that way whatever the chunking. */
function seed(b: PanelBlock, ports: OverviewPort[], prev: DraftBlock[], fallback: Defaults): DraftBlock {
  const was = prev.find((d) => holds(d, b.first));
  const defaults = commonDefaults(ports.filter((p) => holds(b, p.number))) ?? was?.defaults ?? fallback;
  const order = b.order === "columns" && was?.order === "columns_odd_bottom" ? was.order : b.order;
  return { ...b, order, defaults };
}

const asSaved = (blocks: DraftBlock[]): PanelBlock[] => blocks.map(({ defaults: _, ...b }) => b);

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
  const [blocks, setBlocks] = useState<DraftBlock[]>([]);
  const [preset, setPreset] = useState<PresetId | null>(null);
  const [active, setActive] = useState<number | null>(null);
  const [count, setCount] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);

  // Ports the layout owns: everything but an AP's built-in uplink.
  const empty = !a.ports.some((p) => !isIntrinsicUplink(p, a.kind));

  // A fresh draft every time it opens: the saved blocks, or the default
  // drawing spelled out as blocks (nothing at all on an empty appliance).
  // The appliance-wide commonest kind of port: where a block with no port of
  // its own starts.
  const fallback = commonDefaults(a.ports) ?? BLANK;
  const seeded = (bs: PanelBlock[], prev: DraftBlock[] = []) => bs.map((b) => seed(b, a.ports, prev, fallback));

  useEffect(() => {
    if (!isOpen) return;
    setBlocks(seeded(a.panel_layout?.blocks ?? presetBlocks(a.ports, "default")));
    setPreset(a.panel_layout || empty ? null : "default");
    setActive(null);
    setCount(START_COUNT[a.kind]);
    setConfirmOpen(false);
  }, [isOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  // A port a block would create, as the preview draws it: with the defaults
  // of the block that creates it, so a block set to SFP+ is drawn as cages.
  const virtual = (n: number): OverviewPort => {
    const d = blocks.find((b) => holds(b, n))?.defaults ?? fallback;
    return {
      id: `new-${n}`,
      appliance_id: a.id,
      number: n,
      label: null,
      speed: (d.speed || null) as PortSpeed | null,
      media: (d.media || null) as PortMedia | null,
      poe: d.poe,
      role: "access",
      bond_id: null,
      created_at: "",
      updated_at: "",
      peer: null,
    };
  };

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
    mutationFn: (draft: DraftBlock[] | null) =>
      updateAppliancePanel(a.id, {
        panel_layout: draft ? { blocks: asSaved(draft) } : null,
        range_defaults: (draft ?? []).map((b) => ({
          first: b.first,
          last: b.last,
          speed: (b.defaults.speed || null) as PortSpeed | null,
          media: (b.defaults.media || null) as PortMedia | null,
          poe: b.defaults.poe,
        })),
      }),
    onSuccess: () => {
      // Ports come and go with their cables and bond memberships.
      invalidateWiring(queryClient);
      setConfirmOpen(false);
      onClose();
    },
  });

  const patch = (i: number, p: Partial<DraftBlock>) => {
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
    const b: PanelBlock = { first, last, rows: twoRowPanel ? 2 : 1, order: "columns", align: null, gap_after: false };
    // Ports it already holds decide; else it carries on from the block before.
    const next = seed(b, a.ports, [], blocks[blocks.length - 1]?.defaults ?? fallback);
    setBlocks((bs) => [...bs.map((x, k) => (k === bs.length - 1 ? { ...x, gap_after: true } : x)), next]);
    setActive(blocks.length);
  };

  // "Port 23 is cabled to host-a · eth1 and will be disconnected."
  const consequence = (p: OverviewPort) => {
    const bond = p.bond_id ? (a.bonds.find((b) => b.id === p.bond_id)?.name ?? "its bond") : null;
    const name = portName(p, a.kind);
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
                        layout={problem ? null : { blocks: asSaved(blocks) }}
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
                        setBlocks((bs) => seeded(presetBlocks(presetSource(), p.id), bs));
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
                  <Button size="sm" variant="ghost" className="ml-auto text-link" startContent={<Plus size={13} />} onPress={addBlock}>
                    Add block
                  </Button>
                </div>
                <ol className="overflow-hidden rounded-2xl border border-foreground/[0.06]">
                  {blocks.map((b, i) => {
                    const single = b.first === b.last;
                    const adds = plan?.added.filter((n) => holds(b, n)) ?? [];
                    const setDefaults = (d: Partial<Defaults>) => patch(i, { defaults: { ...b.defaults, ...d } });
                    // The media's speeds (#295); a seeded speed it can't run at
                    // stays listed, so the row shows it and the save's 422 says why.
                    const speeds = portSpeedsFor(b.defaults.media);
                    const speedItems =
                      b.defaults.speed && !speeds.includes(b.defaults.speed as PortSpeed)
                        ? [...speeds, b.defaults.speed as PortSpeed]
                        : speeds;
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
                              { id: "columns_odd_bottom", label: "2 over 1" },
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
                        {/* What the ports this block creates are (#192): a
                            switch is 24 copper ports AND 4 cages. */}
                        {adds.length > 0 && (
                          <div className="flex basis-full flex-wrap items-center gap-2 pl-8">
                            <span className="text-xs text-default-500">
                              New <span className="font-mono">{numberRanges(adds)}</span>
                            </span>
                            <SelectInput
                              aria-label={`Block ${i + 1} new ports' speed`}
                              size="sm"
                              placeholder="Speed"
                              value={b.defaults.speed || null}
                              onChange={(k) => setDefaults({ speed: k == null ? "" : String(k) })}
                              isClearable
                              className="w-[110px]"
                            >
                              {speedItems.map((sp) => (
                                <SelectItem key={sp} id={sp} textValue={sp} />
                              ))}
                            </SelectInput>
                            <SelectInput
                              aria-label={`Block ${i + 1} new ports' media`}
                              size="sm"
                              placeholder="Media"
                              value={b.defaults.media || null}
                              onChange={(k) => {
                                const media = k == null ? "" : String(k);
                                // A picked media brings its typical speed;
                                // clearing it leaves the speed alone.
                                setDefaults(
                                  media && media !== b.defaults.media
                                    ? {
                                        media,
                                        speed: PORT_MEDIA_TYPICAL_SPEED[media as PortMedia],
                                        ...(portPoeAllowed(media) ? {} : { poe: false }),
                                      }
                                    : { media },
                                );
                              }}
                              isClearable
                              className="w-[110px]"
                            >
                              {PORT_MEDIA.map((m) => (
                                <SelectItem key={m} id={m} textValue={m} />
                              ))}
                            </SelectInput>
                            <ToggleSwitch
                              size="sm"
                              isSelected={b.defaults.poe}
                              onValueChange={(v) => setDefaults({ poe: v })}
                              isDisabled={!portPoeAllowed(b.defaults.media) && !b.defaults.poe}
                              aria-label={`Block ${i + 1} new ports' PoE`}
                            >
                              <span className="text-xs text-default-500">PoE</span>
                            </ToggleSwitch>
                          </div>
                        )}
                      </li>
                    );
                  })}
                  {blocks.length === 0 && <li className="px-3.5 py-3 text-[13px] text-default-400">No block: add one, or start from a preset.</li>}
                </ol>
                <p className="mt-2 text-xs text-default-400">
                  The ranges are the appliance's ports: a number inside a block gets a port on save, with the speed, media and PoE
                  set on that block; a port outside every block is deleted. Each port stays editable afterwards, from its inspector.
                  A management port (role MGMT) gets a block of its own, one row, in the middle.
                </p>
              </section>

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
                onPress={() => (removed.length ? setConfirmOpen(true) : save.mutate(blocks))}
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
        onConfirm={() => save.mutate(blocks)}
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
