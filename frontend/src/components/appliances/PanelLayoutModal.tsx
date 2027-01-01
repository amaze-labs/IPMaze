import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, ArrowRight, Check, Plus, RotateCcw, Trash2, Undo2, LayoutGrid } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import { updateAppliancePanel } from "@/api/endpoints/appliances";
import {
  PORT_MEDIA,
  PORT_MEDIA_TYPICAL_SPEED,
  isCellularMedia,
  portPoeAllowed,
  portSpeedsFor,
  type AppliancePanelUpdate,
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
import { numberRanges, peerLabel, peerHidden } from "@/lib/appliances";
import {
  carryOn,
  draftFromSaved,
  holeNumber,
  insertSlot,
  moveStep,
  numberingOf,
  planDraft,
  prefixOfBlock,
  printedProblem,
  regroup,
  removePlace,
  removePort,
  restoreHole,
  setCount,
  setNumbering,
  setPrefix,
  splitBlock,
  startWith,
  swapSlots,
  unnumberedIndexes,
  type Defaults,
  type DraftBlock,
  type Slot,
  type SlotRef,
  type Uplink,
  uplinkOf,
} from "@/lib/panelDraft";
import { PANEL_PORTS_MAX, PRESETS, layoutProblem, panelPlan, presetBlocks, type PresetId } from "@/lib/panelLayout";
import { isIntrinsicUplink, portName } from "@/lib/ports";
import { cn } from "@/lib/utils";
import { PoeSelect } from "@/components/common/Poe";
import { poeFields, poeSupply } from "@/lib/poe";
import { eyebrow } from "@/components/common/Section";
import { useMoreToTheRight } from "@/lib/useMoreToTheRight";

const BLANK: Defaults = { speed: "", media: "", poe: false, poe_standard: null };
const PRINTED_MAX = 65535;
/** The backend's `PORT_PREFIX_MAX`. */
const PREFIX_MAX = 32;

type Seed = Pick<OverviewPort, "role" | "speed" | "media" | "poe" | "poe_standard">;

/** What most of these ports already are: the natural default for the ones a
 *  block adds. Null when none is an access port. */
function commonDefaults(ports: Seed[]): Defaults | null {
  const counts = new Map<string, number>();
  for (const p of ports) {
    if (p.role !== "access") continue;
    const k = JSON.stringify([p.speed ?? "", p.media ?? "", p.poe, p.poe_standard ?? null]);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const best = [...counts.entries()].sort((x, y) => y[1] - x[1])[0]?.[0];
  if (!best) return null;
  const [speed, media, poe, poe_standard] = JSON.parse(best) as [string, string, boolean, Defaults["poe_standard"]];
  return { speed, media, poe, poe_standard };
}

/** What goes before a block's numbers (#636), live. Null = its ports don't
 *  agree: empty until something is typed, which then goes to all of them. */
function PrefixField({
  value,
  onCommit,
  placeholder,
  "aria-label": ariaLabel,
}: {
  value: string | null;
  onCommit: (prefix: string) => void;
  placeholder: string;
  "aria-label": string;
}) {
  const [text, setText] = useState(value ?? "");
  useEffect(() => setText((now) => (now.trim() === (value ?? "") ? now : (value ?? ""))), [value]);
  return (
    <TextInput
      aria-label={ariaLabel}
      size="sm"
      value={text}
      maxLength={PREFIX_MAX}
      placeholder={placeholder}
      autoComplete="off"
      spellCheck="false"
      onValueChange={(v) => {
        setText(v);
        if (v.trim() !== value) onCommit(v.trim());
      }}
      className="w-[76px] font-mono"
    />
  );
}

const printedOf = (s: Slot) => (s.kind === "hole" ? null : s.printed);
const isNew = (s: Slot): s is Extract<Slot, { kind: "new" }> => s.kind === "new";

/** How many ports to start a fresh appliance's presets from. */
const START_COUNT: Partial<Record<ApplianceOverview["kind"], string>> = { switch: "24", router: "5", ap: "0" };

/** A whole number typed into a small field. `live` commits every valid
 *  keystroke (a first number: renumbering is harmless); otherwise it commits
 *  on Enter or when the field loses focus (a count: typing 24 must not pass
 *  through 2 and drop the ports in between). */
function WholeNumberField({
  value,
  min,
  max,
  live = false,
  onCommit,
  "aria-label": ariaLabel,
}: {
  value: number;
  min: number;
  max: number;
  live?: boolean;
  onCommit: (n: number) => void;
  "aria-label": string;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const parse = (v: string) => (/^\d{1,5}$/.test(v.trim()) ? Number(v.trim()) : NaN);
  const n = parse(text);
  const ok = n >= min && n <= max;
  const commit = () => {
    if (ok && n !== value) onCommit(n);
    else if (!ok) setText(String(value));
  };
  return (
    <TextInput
      aria-label={ariaLabel}
      size="sm"
      inputMode="numeric"
      value={text}
      onValueChange={(v) => {
        setText(v);
        const m = parse(v);
        if (live && m >= min && m <= max) onCommit(m);
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
        }
      }}
      isInvalid={!ok}
      className="w-[64px]"
    />
  );
}

/** The appliance's ports ARE its front panel (#177): blocks of ports, left to
 *  right, with a live preview that is the detail page's own panel. The draft
 *  is slots (`lib/panelDraft.ts`, #519): a block's count adds or removes
 *  ports, its Numbers say what the device prints, and the places are worked
 *  out once, on save. Saving creates the dashed ports and deletes the ones no
 *  block holds (behind a confirm), in one transaction server-side. */
export function PanelLayoutModal({ a, isOpen, onClose }: { a: ApplianceOverview; isOpen: boolean; onClose: () => void }) {
  const { t } = useTranslation(["appliances", "common"]);
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<DraftBlock[]>([]);
  const [preset, setPreset] = useState<PresetId | null>(null);
  const [active, setActive] = useState<number | null>(null);
  const [startCount, setStartCount] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  // What the preview has selected: a port or a port to create (by its id or
  // key, so it follows the port), or an empty place (by its slot).
  const [selected, setSelected] = useState<{ id: string } | { hole: SlotRef } | null>(null);
  // Where an AP's uplink is drawn: never a slot, so never moved or numbered.
  const [uplink, setUplink] = useState<Uplink>(null);
  const keys = useRef(0);
  const newKey = () => `new-${++keys.current}`;

  // Ports the layout owns: everything but an AP's built-in uplink.
  const owned = useMemo(() => a.ports.filter((p) => !isIntrinsicUplink(p, a.kind)), [a.ports, a.kind]);
  const empty = owned.length === 0;
  const byId = useMemo(() => new Map(a.ports.map((p) => [p.id, p])), [a.ports]);
  // The appliance-wide commonest kind of port: where a block with no port of
  // its own starts.
  const fallback = commonDefaults(a.ports) ?? BLANK;

  // A fresh draft every time it opens: the saved blocks, or the default
  // drawing spelled out as blocks (nothing at all on an empty appliance),
  // an AP's uplink where they draw it.
  useEffect(() => {
    if (!isOpen) return;
    keys.current = 0;
    const seed = (b: PanelBlock) =>
      commonDefaults(a.ports.filter((p) => p.number >= b.first && p.number <= b.last && !(b.holes ?? []).includes(p.number))) ??
      fallback;
    const saved = a.panel_layout?.blocks ?? presetBlocks(a.ports, "default");
    setDraft(draftFromSaved(a.ports, saved, a.kind, seed, newKey));
    setUplink(uplinkOf(a.ports, saved, a.kind));
    setPreset(a.panel_layout || empty ? null : "default");
    setActive(null);
    setStartCount((START_COUNT[a.kind] ?? "0"));
    setConfirmOpen(false);
    setSelected(null);
  }, [isOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  const plan = useMemo(() => planDraft(draft, a.ports, a.kind, uplink), [draft, a.ports, a.kind, uplink]);

  // A port the draft creates, as the preview draws it: with the defaults of
  // the block that creates it, so a block set to SFP+ is drawn as cages.
  const virtual = (id: string, number: number, printed: number | null, prefix: string, d: Defaults): OverviewPort => ({
    id,
    appliance_id: a.id,
    number,
    printed_number: printed,
    number_prefix: prefix,
    label: null,
    speed: (d.speed || null) as PortSpeed | null,
    media: (d.media || null) as PortMedia | null,
    poe: d.poe,
    poe_standard: d.poe_standard,
    role: "access",
    bond_id: null,
    mac: null,
    bridges: [],
    created_at: "",
    updated_at: "",
    peer: null,
    path: [],
  });

  // The ports as the save leaves them: each at its place with its slot's
  // printed number, ranked like the read models, so the preview and the
  // confirm name them as the saved app will.
  const draftPorts = useMemo(() => {
    const out: OverviewPort[] = a.ports.filter((p) => isIntrinsicUplink(p, a.kind));
    for (const b of draft) {
      for (const s of b.slots) {
        if (s.kind === "port") {
          const p = byId.get(s.id);
          if (p) out.push({ ...p, number: plan.places.get(s.id)!, printed_number: s.printed, number_prefix: s.prefix });
        } else if (s.kind === "new") out.push(virtual(s.key, plan.places.get(s.key)!, s.printed, s.prefix, b.defaults));
      }
    }
    const rank = unnumberedIndexes(out, a.kind);
    return out.map((p) => ({ ...p, unnumbered_index: rank.get(p.id) ?? null }));
  }, [draft, plan, a.ports, a.kind, byId]); // eslint-disable-line react-hooks/exhaustive-deps
  // An access point left with no port but its uplink saves no block (#642),
  // whatever empty places the draft still shows.
  const bare = a.kind === "ap" && draft.every((b) => b.slots.every((s) => s.kind === "hole"));
  const blocks = bare ? [] : plan.layout;
  const newIds = new Set(draft.flatMap((b) => b.slots.filter(isNew).map((s) => s.key)));
  // The server's rule over the ports at their new places: what no block holds is deleted.
  const removed = panelPlan(
    a.ports.map((p) => (plan.places.has(p.id) ? { ...p, number: plan.places.get(p.id)! } : p)),
    blocks,
    a.kind
  ).removed;
  const twice = printedProblem(draft);
  const problem = layoutProblem(blocks, a.kind) ?? (twice !== null ? t("layout.problem.printedTwice", { n: twice }) : null);
  const twoRowPanel = draft.some((b) => b.rows === 2);

  // Slot lookups: a port or a port to create by id / key, an empty place by its place.
  const refOf = (id: string): SlotRef | null => {
    for (const [block, b] of draft.entries()) {
      const index = b.slots.findIndex((s) => (s.kind === "port" && s.id === id) || (s.kind === "new" && s.key === id));
      if (index >= 0) return { block, index };
    }
    return null;
  };
  const holeAt = (place: number): SlotRef | null => {
    const block = draft.findIndex((b, k) => place >= plan.bases[k] && place < plan.bases[k] + b.slots.length);
    if (block < 0) return null;
    const index = place - plan.bases[block];
    return draft[block].slots[index]?.kind === "hole" ? { block, index } : null;
  };
  // A "+" between columns of the preview: its layout block is a draft block,
  // or (before its first slot) the AP's uplink, which then stands alone.
  const splitAt = (layoutBlock: number, after: number) => {
    const k = plan.blockOf[layoutBlock];
    if (k === null || k === undefined) return;
    const index = after - plan.bases[k];
    if (index < 0) {
      if (uplink === "lead")
        change(draft, undefined, { first: 0, last: 0, rows: 1, order: "columns", align: draft[k].rows === 2 ? "middle" : null, gap_after: true, holes: [] });
      return;
    }
    change(splitBlock(draft, k, index));
  };
  const holeNumberAt = (place: number) => {
    const r = holeAt(place);
    return r ? holeNumber(draft[r.block], r.index) : null;
  };
  const holeName = (r: SlotRef) => {
    const n = holeNumber(draft[r.block], r.index);
    return n === null ? null : `${prefixOfBlock(draft[r.block]) ?? ""}${n}`;
  };

  /** A new draft. Its preset no longer applies, and an empty place's
   *  selection is dropped (unless given), since its slot may have moved. */
  const change = (next: DraftBlock[], sel?: typeof selected, nextUplink?: Uplink) => {
    setPreset(null);
    setDraft(next);
    if (nextUplink !== undefined) setUplink(nextUplink);
    setSelected((s) => (sel !== undefined ? sel : s && "hole" in s ? null : s));
  };
  const replaceAt = (i: number, b: DraftBlock) => draft.map((x, k) => (k === i ? b : x));

  // Connected = cabled, in a bond or on an Internet line: never removed alone.
  const connection = (p: OverviewPort) =>
    p.peer || peerHidden(p) ? t("layout.selection.cabled") : p.bond_id ? t("layout.selection.bonded") : p.uplink ? t("layout.selection.uplink") : null;
  const selectedPort = selected && "id" in selected ? (draftPorts.find((p) => p.id === selected.id) ?? null) : null;
  const selectedHole =
    selected && "hole" in selected && draft[selected.hole.block]?.slots[selected.hole.index]?.kind === "hole" ? selected.hole : null;

  // Presets lay out the draft's slots in their order; an empty appliance has
  // none yet, so they lay out N new ports, numbered 1..N, with N picked here.
  const countN = /^\d+$/.test(startCount.trim()) ? Number(startCount) : NaN;
  const countOk = !empty || (countN >= 0 && countN <= PANEL_PORTS_MAX);
  const applyPreset = (id: PresetId) => {
    const holder = new Map<Slot, DraftBlock>();
    const slots: Slot[] = [];
    if (empty) {
      for (let i = 0; i < (countOk ? countN : 0); i++) slots.push({ kind: "new", key: newKey(), printed: i + 1, prefix: "" });
    } else {
      for (const b of draft)
        for (const s of b.slots)
          if (s.kind !== "hole") {
            slots.push(s);
            holder.set(s, b);
          }
    }
    // Pseudo-ports numbered by their slot's position: what presetBlocks reads.
    const pseudo = slots.map((s, i) => {
      const p = s.kind === "port" ? byId.get(s.id) : undefined;
      const d = holder.get(s)?.defaults ?? fallback;
      return {
        id: p?.id ?? (s.kind === "new" ? s.key : String(i)),
        number: i + 1,
        role: p?.role ?? ("access" as const),
        speed: p ? p.speed : ((d.speed || null) as PortSpeed | null),
        media: p ? p.media : ((d.media || null) as PortMedia | null),
        poe: p ? p.poe : d.poe,
        poe_standard: p ? p.poe_standard : d.poe_standard,
      };
    });
    const next = regroup(
      slots,
      presetBlocks(pseudo, id),
      (r) => commonDefaults(pseudo.slice(r.first - 1, r.last)) ?? holder.get(slots[r.first - 1])?.defaults ?? fallback
    ).map((b) => {
      // A preset keeps the block's "2 over 1" (#193): the switch numbers
      // that way whatever the chunking.
      const was = holder.get(b.slots[0]);
      return b.order === "columns" && was?.order === "columns_odd_bottom" ? { ...b, order: was.order } : b;
    });
    setPreset(id);
    setDraft(next);
    // A preset draws an AP's uplink first, as the default drawing does.
    setUplink(a.ports.some((p) => isIntrinsicUplink(p, a.kind)) ? "lead" : null);
    setSelected(null);
    setActive(null);
  };

  const save = useMutation({
    mutationFn: (body: AppliancePanelUpdate) => updateAppliancePanel(a.id, body),
    onSuccess: () => {
      // Ports come and go with their cables and bond memberships.
      invalidateWiring(queryClient);
      setConfirmOpen(false);
      onClose();
    },
  });
  const saveDraft = () =>
    save.mutate({
      panel_layout: { blocks },
      port_numbers: plan.port_numbers,
      range_defaults: plan.range_defaults,
      printed_numbers: plan.printed_numbers,
    });

  const patch = (i: number, p: Partial<DraftBlock>) => {
    const next = { ...draft[i], ...p };
    // align is a one-row setting; the server refuses it otherwise.
    if (next.rows === 2) next.align = null;
    else if (p.rows === 1 && next.align === null && next.slots.length === 1) next.align = "middle";
    change(replaceAt(i, next));
  };

  // The numbers a block starts from when it is switched to From: its own,
  // else on from the other blocks.
  const fromStart = (i: number) => {
    const b = draft[i];
    const first = b.slots.findIndex((s) => printedOf(s) !== null);
    if (first >= 0) return Math.max(0, printedOf(b.slots[first])! - first);
    return startWith(draft, i, "");
  };
  const fromMax = (b: DraftBlock) => PRINTED_MAX - (b.slots.length - 1);

  const addBlock = () => {
    const prev = draft[draft.length - 1];
    const size = a.kind === "ap" ? 4 : 8;
    // The numbering carries on from the block before; nothing before, from 1.
    let next = prev ? carryOn(prev) : { n: 1, prefix: "" };
    if (next && next.n + size - 1 > PRINTED_MAX) next = null;
    const b: DraftBlock = {
      slots: Array.from({ length: size }, (_, i) => ({ kind: "new" as const, key: newKey(), printed: next && next.n + i, prefix: next?.prefix ?? "" })),
      rows: twoRowPanel ? 2 : 1,
      order: "columns",
      align: null,
      gap_after: false,
      defaults: prev?.defaults ?? fallback,
    };
    change([...draft.map((x, k) => (k === draft.length - 1 ? { ...x, gap_after: true } : x)), b]);
    setActive(draft.length);
  };

  // "Port 23 is cabled to host-a · eth1 and will be disconnected."
  const consequence = (p: OverviewPort) => {
    const bond = p.bond_id ? (a.bonds.find((b) => b.id === p.bond_id)?.name ?? t("layout.itsBond")) : null;
    const name = portName(p, a.kind);
    const peer = p.peer ? peerLabel(p.peer) : peerHidden(p) ? t("common:cantSee") : null;
    if (peer && bond) return t("layout.consequence.cabledBond", { name, peer, bond });
    if (peer) return t("layout.consequence.cabled", { name, peer });
    if (bond) return t("layout.consequence.bond", { name, bond });
    return null;
  };
  const flagged = removed.map((p) => [p, consequence(p)] as const).filter(([, c]) => c !== null);
  const removedNames = removed.map((p) => portName(p, a.kind)).join(", ");

  const status = (() => {
    // A fresh appliance: the preview already says what to do.
    if (draft.length === 0 && draftPorts.length === 0) return null;
    if (problem)
      return (
        <span className="ml-auto inline-flex items-center gap-1.5 text-xs text-warning">
          <AlertTriangle size={13} aria-hidden />
          {problem}
        </span>
      );
    const parts = [t("common:counts.ports", { count: draftPorts.length })];
    if (newIds.size) parts.push(t("layout.status.new", { n: newIds.size }));
    if (removed.length) parts.push(t("layout.status.removed", { n: removed.length }));
    return (
      <span className={cn("ml-auto inline-flex items-center gap-1.5 text-xs", removed.length ? "text-warning" : "text-success")}>
        {removed.length ? <AlertTriangle size={13} aria-hidden /> : <Check size={13} aria-hidden />}
        {parts.join(" · ")}
      </span>
    );
  })();

  const [previewHost, setPreviewHost] = useState<HTMLDivElement | null>(null);
  const moreRight = useMoreToTheRight(previewHost);
  const lastRef = draft.length ? { block: draft.length - 1, index: draft[draft.length - 1].slots.length - 1 } : null;

  return (
    <>
      <Modal isOpen={isOpen} onOpenChange={(o) => !o && onClose()} size="xl" aria-label={t("layout.title")}>
        {(close) => (
          <>
            <ModalHeader
              icon={LayoutGrid}
              title={t("layout.title")}
              context={`${a.name} · ${a.ports.length ? t("common:counts.ports", { count: a.ports.length }) : t("layout.noPortsYet")}`}
            />
            <ModalBody className="flex flex-col gap-5">
              <section className="flex flex-col gap-2.5 rounded-[18px] border border-foreground/[0.06] bg-background/60 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className={eyebrow}>{t("layout.preview")}</h3>
                  {status}
                </div>
                {draftPorts.length === 0 ? (
                  <p className="text-sm text-default-400">{t("layout.emptyPreview")}</p>
                ) : (
                  <div className="flex flex-col gap-1">
                    {/* On a phone the panel is wider than the sheet: fade its
                        right edge and say it scrolls, while it does. */}
                    <div
                      ref={setPreviewHost}
                      className={cn(
                        moreRight && "max-sm:[mask-image:linear-gradient(to_right,black_calc(100%_-_40px),transparent)]"
                      )}
                    >
                      <FrontPanel
                        appliance={{ ...a, ports: draftPorts }}
                        layout={{ blocks: plan.layout }}
                        newIds={newIds}
                        onSplit={splitAt}
                        selectedIds={selectedPort ? new Set([selectedPort.id]) : undefined}
                        onSelect={(p) => setSelected((s) => (s && "id" in s && s.id === p.id ? null : { id: p.id }))}
                        selectedHole={selectedHole ? plan.bases[selectedHole.block] + selectedHole.index : null}
                        onSelectHole={(place) => {
                          const r = holeAt(place);
                          if (!r) return;
                          setSelected((s) =>
                            s && "hole" in s && s.hole.block === r.block && s.hole.index === r.index ? null : { hole: r }
                          );
                        }}
                        holeLabel={(place) => {
                          const n = holeNumberAt(place);
                          return n === null ? null : String(n);
                        }}
                        holeAriaLabel={(place) => {
                          const r = holeAt(place);
                          const n = r && holeName(r);
                          return n === null ? t("panel.aria.holeUnnumbered") : t("panel.aria.hole", { n });
                        }}
                        onDrop={(fromId, drop) => {
                          const from = refOf(fromId);
                          const to = drop.kind === "hole" ? holeAt(drop.place) : refOf(drop.toId);
                          if (!from || !to) return;
                          change(drop.kind === "insert" ? insertSlot(draft, from, to, drop.side) : swapSlots(draft, from, to));
                        }}
                        // Ports in a block, and ports to create; never an AP's uplink.
                        canDrag={(p) => refOf(p.id) !== null}
                        canDropOn={(p) => refOf(p.id) !== null}
                      />
                    </div>
                    {moreRight && (
                      <p aria-hidden className="self-end text-[11px] text-default-400 sm:hidden">
                        {t("layout.scroll")}
                      </p>
                    )}
                  </div>
                )}
                {selectedPort &&
                  (() => {
                    const p = selectedPort;
                    const r = refOf(p.id);
                    const why = connection(p);
                    const atStart = !r || (r.block === 0 && r.index === 0);
                    const atEnd = !r || (r.block === lastRef!.block && r.index === lastRef!.index);
                    return (
                      <div className="flex flex-wrap items-center gap-2 rounded-xl bg-content2/60 px-3 py-2 text-xs">
                        <span className="font-medium">{portName(p, a.kind)}</span>
                        <Button
                          size="sm"
                          variant="ghost"
                          startContent={<ArrowLeft size={13} />}
                          isDisabled={atStart}
                          onPress={() => r && change(moveStep(draft, r, -1))}
                        >
                          {t("layout.selection.left")}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          startContent={<ArrowRight size={13} />}
                          isDisabled={atEnd}
                          onPress={() => r && change(moveStep(draft, r, 1))}
                        >
                          {t("layout.selection.right")}
                        </Button>
                        <Button
                          size="sm"
                          variant="danger-soft"
                          startContent={<Trash2 size={13} />}
                          isDisabled={!r || !!why}
                          onPress={() => r && change(removePort(draft, r), { hole: r })}
                        >
                          {t("layout.selection.remove")}
                        </Button>
                        {why && <span className="text-default-400">{t("layout.selection.cantRemove", { why })}</span>}
                      </div>
                    );
                  })()}
                {selectedHole &&
                  (() => {
                    const n = holeName(selectedHole);
                    return (
                      <div className="flex flex-wrap items-center gap-2 rounded-xl bg-content2/60 px-3 py-2 text-xs">
                        <span className="font-medium">
                          {n === null ? t("layout.selection.holeUnnumbered") : t("layout.selection.hole", { n })}
                        </span>
                        <Button
                          size="sm"
                          variant="ghost"
                          startContent={<Undo2 size={13} />}
                          onPress={() => change(restoreHole(draft, selectedHole, newKey), null)}
                        >
                          {t("layout.selection.restore")}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          startContent={<Trash2 size={13} />}
                          onPress={() => change(removePlace(draft, selectedHole), null)}
                        >
                          {t("layout.selection.removePlace")}
                        </Button>
                      </div>
                    );
                  })()}
                <p className="text-xs text-default-400">
                  {removed.length > 0 && (
                    <span className="text-warning">
                      <Trans
                        t={t}
                        i18nKey="layout.deletedOnSave"
                        values={{ names: removedNames }}
                        components={{ mono: <span className="font-mono" /> }}
                      />{" "}
                    </span>
                  )}
                  {newIds.size > 0 && `${t("layout.dashedNew")} `}
                  {draftPorts.length > 0 && `${t("layout.editHint")} ${t("layout.splitHint")}`}
                </p>
              </section>

              <section>
                <div className="mb-2 flex flex-wrap items-end gap-x-3 gap-y-2">
                  <h3 className={eyebrow}>{t("layout.startFrom")}</h3>
                  {empty && (
                    <label className="ml-auto flex items-center gap-2 text-xs text-default-500">
                      {a.kind === "ap" ? t("layout.clientPorts") : t("layout.ports")}
                      <TextInput
                        aria-label={a.kind === "ap" ? t("layout.clientPorts") : t("layout.numberOfPorts")}
                        size="sm"
                        inputMode="numeric"
                        value={startCount}
                        onValueChange={setStartCount}
                        isInvalid={!countOk}
                        className="w-[80px]"
                      />
                    </label>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {PRESETS.map((id) => (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={preset === id}
                      disabled={!countOk}
                      onClick={() => applyPreset(id)}
                      className={cn(
                        "flex flex-col gap-0.5 rounded-[14px] border px-3 py-2.5 text-left text-[13px] disabled:opacity-50",
                        preset === id ? "border-primary/60 bg-primary/10" : "border-foreground/[0.08] hover:border-foreground/20"
                      )}
                    >
                      <span className="font-medium">{t(`layout.presets.${id}.label`)}</span>
                      <span className="text-[11px] text-default-400">{t(`layout.presets.${id}.hint`)}</span>
                    </button>
                  ))}
                </div>
              </section>

              <section>
                <div className="mb-2 flex items-center gap-2">
                  <h3 className={eyebrow}>{t("layout.blocks")}</h3>
                  <Button size="sm" variant="ghost" className="ml-auto text-link" startContent={<Plus size={13} />} onPress={addBlock}>
                    {t("layout.addBlock")}
                  </Button>
                </div>
                <ol className="overflow-hidden rounded-2xl border border-foreground/[0.06]">
                  {draft.map((b, i) => {
                    const n = i + 1;
                    const single = b.slots.length === 1;
                    const holes = b.slots.filter((s) => s.kind === "hole").length;
                    const numbering = numberingOf(b);
                    const prefix = prefixOfBlock(b);
                    const adds = b.slots.filter(isNew);
                    const addsNumbered = adds.map((s) => s.printed).filter((x): x is number => x !== null);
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
                          "flex flex-wrap items-center gap-x-2.5 gap-y-2 border-t border-foreground/[0.06] px-2.5 py-2.5 text-[12.5px] sm:px-3.5 first:border-t-0",
                          active === i && "bg-primary/[0.06]"
                        )}
                      >
                        <span className="w-5 font-mono text-default-400">{n}</span>
                        {/* How many places: ports, and the empty ones among them. */}
                        <span className="flex items-center gap-1.5">
                          <WholeNumberField
                            aria-label={t("layout.block.count", { n })}
                            value={b.slots.length}
                            min={1}
                            max={PANEL_PORTS_MAX}
                            onCommit={(c) => change(replaceAt(i, setCount(b, c, newKey)))}
                          />
                          <span className="text-default-500">
                            {t("layout.block.portsUnit", { count: b.slots.length })}
                            {holes > 0 && ` ${t("layout.block.empty", { count: holes })}`}
                          </span>
                        </span>
                        {/* What the device prints: From N, None, or each port its own. */}
                        <span className="flex flex-wrap items-center gap-1.5">
                          <span className="text-default-500">{t("layout.block.numbersCaption")}</span>
                          <SelectInput
                            aria-label={t("layout.block.numbers", { n })}
                            size="sm"
                            value={numbering.kind}
                            onChange={(k) => {
                              if (k === "none") change(replaceAt(i, setNumbering(b, { kind: "none" })));
                              else if (k === "from")
                                change(replaceAt(i, setNumbering(b, { kind: "from", n: Math.min(fromStart(i), fromMax(b)), prefix: prefix ?? "" })));
                            }}
                            className="w-[112px]"
                          >
                            <SelectItem id="from" textValue={t("layout.block.numbersFrom")} />
                            <SelectItem id="none" textValue={t("layout.block.numbersNone")} />
                            {numbering.kind === "custom" ? (
                              <SelectItem id="custom" textValue={t("layout.block.numbersCustom")} isDisabled />
                            ) : null}
                          </SelectInput>
                          {numbering.kind !== "none" && (
                            <PrefixField
                              aria-label={t("layout.block.prefix", { n })}
                              placeholder={t("layout.block.prefixPlaceholder")}
                              value={prefix}
                              onCommit={(x) => change(setPrefix(draft, i, x))}
                            />
                          )}
                          {numbering.kind === "from" && (
                            <WholeNumberField
                              aria-label={t("layout.block.numbersStart", { n })}
                              value={numbering.n}
                              min={0}
                              max={fromMax(b)}
                              live
                              onCommit={(start) => change(replaceAt(i, setNumbering(b, { kind: "from", n: start, prefix: numbering.prefix })))}
                            />
                          )}
                        </span>
                        <Segmented
                          size="sm"
                          label={t("layout.block.rows", { n })}
                          value={String(b.rows) as "1" | "2"}
                          onChange={(v) => patch(i, { rows: Number(v) as 1 | 2 })}
                          options={[
                            { id: "1", label: t("layout.block.oneRow") },
                            { id: "2", label: t("layout.block.twoRows") },
                          ]}
                        />
                        {b.rows === 1 ? (
                          <Segmented
                            size="sm"
                            label={t("layout.block.sits", { n })}
                            value={b.align ?? "top"}
                            onChange={(v) => patch(i, { align: v })}
                            options={[
                              { id: "top", label: t("layout.block.top") },
                              { id: "middle", label: t("layout.block.middle") },
                              { id: "bottom", label: t("layout.block.bottom") },
                            ]}
                          />
                        ) : single ? null : (
                          <Segmented
                            size="sm"
                            label={t("layout.block.numbering", { n })}
                            value={b.order}
                            onChange={(v) => patch(i, { order: v })}
                            options={[
                              { id: "columns", label: t("layout.block.oneOverTwo") },
                              { id: "columns_odd_bottom", label: t("layout.block.twoOverOne") },
                              { id: "rows", label: t("layout.block.oneToN") },
                            ]}
                          />
                        )}
                        <span className="ml-auto flex items-center gap-3">
                          {i < draft.length - 1 && (
                            <ToggleSwitch size="sm" isSelected={b.gap_after} onValueChange={(v) => patch(i, { gap_after: v })}>
                              <span className="text-xs text-default-500">{t("layout.block.gapAfter")}</span>
                            </ToggleSwitch>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            isIconOnly
                            aria-label={t("layout.block.remove", { n })}
                            className="text-default-400"
                            onPress={() => {
                              change(draft.filter((_, k) => k !== i));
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
                              {addsNumbered.length ? (
                                <Trans
                                  t={t}
                                  i18nKey="layout.block.newRanges"
                                  values={{ ranges: numberRanges(addsNumbered, prefix ?? "") }}
                                  components={{ mono: <span className="font-mono" /> }}
                                />
                              ) : (
                                t("layout.block.newCount", { count: adds.length })
                              )}
                            </span>
                            <SelectInput
                              aria-label={t("layout.block.newMedia", { n })}
                              size="sm"
                              placeholder={t("inspector.media")}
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
                                        ...(portPoeAllowed(media) ? {} : poeFields("none")),
                                      }
                                    : { media }
                                );
                              }}
                              isClearable
                              className="w-[110px]"
                            >
                              {PORT_MEDIA.filter((m) => !isCellularMedia(m)).map((m) => (
                                <SelectItem key={m} id={m} textValue={m} />
                              ))}
                            </SelectInput>
                            <SelectInput
                              aria-label={t("layout.block.newSpeed", { n })}
                              size="sm"
                              placeholder={t("portForm.speed")}
                              value={b.defaults.speed || null}
                              onChange={(k) => setDefaults({ speed: k == null ? "" : String(k) })}
                              isClearable
                              className="w-[110px]"
                            >
                              {speedItems.map((sp) => (
                                <SelectItem key={sp} id={sp} textValue={sp} />
                              ))}
                            </SelectInput>
                            <PoeSelect
                              short
                              size="sm"
                              value={poeSupply(b.defaults)}
                              onChange={(v) => setDefaults(poeFields(v))}
                              isDisabled={!portPoeAllowed(b.defaults.media) && !b.defaults.poe}
                              aria-label={t("layout.block.newPoe", { n })}
                              className="w-[120px]"
                            />
                          </div>
                        )}
                      </li>
                    );
                  })}
                  {draft.length === 0 && <li className="px-3.5 py-3 text-[13px] text-default-400">{t("layout.noBlock")}</li>}
                </ol>
                <p className="mt-2 text-xs text-default-400">
                  {t("layout.help")}{" "}
                  <Trans t={t} i18nKey="layout.helpPrefix" components={{ mono: <span className="font-mono" /> }} />
                </p>
              </section>
            </ModalBody>
            <ModalFooter>
              <Button
                variant="outline"
                startContent={<RotateCcw size={14} />}
                isDisabled={!a.panel_layout || save.isPending}
                onPress={() => save.mutate({ panel_layout: null })}
                className="mr-auto"
              >
                {/* One flex item, so the button's gap doesn't add to the space. */}
                <span>
                  <Trans t={t} i18nKey="layout.reset" components={{ wide: <span className="max-sm:hidden" /> }} />
                </span>
              </Button>
              <Button variant="outline" onPress={close}>
                {t("common:actions.cancel")}
              </Button>
              <Button
                variant="primary"
                isDisabled={!!problem}
                isLoading={save.isPending && !confirmOpen}
                onPress={() => (removed.length ? setConfirmOpen(true) : saveDraft())}
              >
                {t("layout.save")}
              </Button>
            </ModalFooter>
          </>
        )}
      </Modal>

      <ConfirmDialog
        isOpen={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={saveDraft}
        title={t("layout.confirm.title", { count: removed.length })}
        description={
          <div className="flex flex-col gap-2.5">
            <p>
              <Trans
                t={t}
                i18nKey="layout.confirm.body"
                values={{ names: removedNames }}
                components={{ mono: <span className="font-mono text-foreground" /> }}
              />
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
        confirmLabel={t("layout.confirm.ok")}
        cancelLabel={t("common:actions.back")}
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={save.isPending}
      />
    </>
  );
}
