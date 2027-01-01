import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Trans, useTranslation } from "react-i18next";

import { updatePortsVlans } from "@/api/endpoints/appliances";
import { isCellularMedia, type ApplianceOverview, type OverviewPort } from "@/api/schemas";
import { invalidateWiring } from "@/components/bonds/wiring";
import { Chip } from "@/components/common/Chip";
import { ChipInput, chipPreset } from "@/components/common/ChipInput";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { eyebrow } from "@/components/common/Section";
import { Segmented } from "@/components/common/Segmented";
import { Button } from "@/components/ui/Button";
import { TextInput, fieldLabel, fieldLabelSuffix } from "@/components/ui/fields";
import i18n from "@/i18n";
import { portName } from "@/lib/ports";
import { cn } from "@/lib/utils";
import {
  ALL_VLANS,
  NO_VLAN_NAMES,
  hasVlans,
  parseVlans,
  untaggedVlan,
  vlanItems,
  vlanItemText,
  vlanWrite,
  withVlans,
  withoutVlans,
  type VlanDraft,
  type VlanItem,
  type VlanNames,
} from "@/lib/vlans";

const hint = "pl-1 text-[11px] text-default-500";

const itemLabel = (item: VlanItem) => (item.vlans === ALL_VLANS ? i18n.t("appliances:vlans.all") : vlanItemText(item));

/** A list in a sentence, or in a tooltip. */
const listText = (text: string, names: VlanNames) => vlanItems(text, names).map(itemLabel).join(", ");

/** Whether a port has the fields: an unmanaged appliance tags nothing and a
 *  modem has no VLAN, unless one was recorded there. */
export const takesVlans = (managed: boolean, port: OverviewPort): boolean =>
  hasVlans(port) || (managed && !isCellularMedia(port.media));

/** What the provider tags on a WAN port has no name at this site. */
const namesFor = (port: OverviewPort, names: VlanNames) => (port.role === "wan" ? NO_VLAN_NAMES : names);

function VlanChips({ text, names }: { text: string; names: VlanNames }) {
  return (
    <span className="flex min-w-0 flex-wrap gap-1">
      {vlanItems(text, names).map((item) =>
        item.vlans === ALL_VLANS ? (
          <Chip key={item.vlans}>{itemLabel(item)}</Chip>
        ) : (
          <Chip key={item.vlans} mono className="max-w-full">
            {item.vlans}
            {item.name && <span className="min-w-0 truncate font-sans text-default-400">{item.name}</span>}
          </Chip>
        ),
      )}
    </span>
  );
}

/** The port's VLANs as rows of the inspector's label / value grid. */
export function VlanRows({ managed, port, names }: { managed: boolean; port: OverviewPort; names: VlanNames }) {
  const { t } = useTranslation("appliances");
  if (!takesVlans(managed, port)) return null;
  const known = namesFor(port, names);
  return (
    <>
      {!hasVlans(port) && (
        <>
          <span className="text-default-400">VLAN</span>
          <span className="text-default-400">{t("vlans.notRecorded")}</span>
        </>
      )}
      {port.untagged_vlan != null && (
        <>
          <span className="text-default-400">{t("vlans.untagged")}</span>
          <VlanChips text={`${port.untagged_vlan}`} names={known} />
        </>
      )}
      {port.tagged_vlans && (
        <>
          <span className="text-default-400">{t("vlans.tagged")}</span>
          <VlanChips text={port.tagged_vlans} names={known} />
        </>
      )}
    </>
  );
}

/** The same in a port's tooltip on the front panel. */
export function VlanTip({ port, names }: { port: OverviewPort; names: VlanNames }) {
  const { t } = useTranslation("appliances");
  const known = namesFor(port, names);
  return (
    <>
      {port.untagged_vlan != null && (
        <span className="text-default-600">
          <span className="text-default-400">{t("vlans.untagged")}</span> {listText(`${port.untagged_vlan}`, known)}
        </span>
      )}
      {port.tagged_vlans && (
        <span className="line-clamp-3 text-default-600">
          <span className="text-default-400">{t("vlans.tagged")}</span> {listText(port.tagged_vlans, known)}
        </span>
      )}
    </>
  );
}

/** VLANs one press away. */
function Presets({ ids, all, names, onPick }: { ids: number[]; all?: boolean; names: VlanNames; onPick: (vlans: string) => void }) {
  const { t } = useTranslation("appliances");
  if (ids.length === 0 && !all) return null;
  return (
    <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
      {all && (
        <button type="button" className={chipPreset} onClick={() => onPick(ALL_VLANS)}>
          + {t("vlans.all")}
        </button>
      )}
      {ids.map((id) => (
        <button key={id} type="button" className={chipPreset} onClick={() => onPick(`${id}`)}>
          + {id} <span className="font-sans">{names.get(id)}</span>
        </button>
      ))}
    </div>
  );
}

/** The tagged VLANs of a draft: chips, the field that adds more, and the
 *  site's own ones below it. */
function TaggedInput({
  value,
  onChange,
  names,
  wan = false,
}: {
  value: VlanDraft;
  onChange: (d: VlanDraft) => void;
  names: VlanNames;
  wan?: boolean;
}) {
  const { t } = useTranslation("appliances");
  const items = vlanItems(value.tagged, names);
  const every = value.tagged === ALL_VLANS;
  const have = parseVlans(value.tagged) ?? new Set<number>();
  const add = (vlans: string) => onChange({ ...value, tagged: withVlans(value.tagged, vlans) });
  return (
    <div className="flex flex-col gap-2">
      <ChipInput
        aria-label={t("vlans.taggedField")}
        values={items.map(itemLabel)}
        draft={value.typed}
        onDraftChange={(typed) => onChange({ ...value, typed, bad: false })}
        onCommit={() =>
          onChange(
            parseVlans(value.typed) === null
              ? { ...value, bad: true }
              : { ...value, tagged: withVlans(value.tagged, value.typed), typed: "", bad: false },
          )
        }
        onRemove={(label) => {
          const item = items.find((i) => itemLabel(i) === label);
          if (item) onChange({ ...value, tagged: withoutVlans(value.tagged, item.vlans) });
        }}
        removeLabel={(vlan) => t("vlans.remove", { vlan })}
        placeholder={t("vlans.placeholder")}
        isInvalid={value.bad}
        errorMessage={value.bad ? t("vlans.taggedInvalid") : undefined}
      />
      {!every && <Presets all={!wan} ids={[...names.keys()].filter((id) => !have.has(id))} names={names} onPick={add} />}
    </div>
  );
}

/** The two fields of a port's form. */
export function VlanFields({
  value,
  onChange,
  names,
  wan,
  bond,
}: {
  value: VlanDraft;
  onChange: (d: VlanDraft) => void;
  names: VlanNames;
  wan: boolean;
  /** The LAG the port is in: a save reaches all its ports. */
  bond?: { name: string; ports: string };
}) {
  const { t } = useTranslation("appliances");
  const known = wan ? NO_VLAN_NAMES : names;
  const untagged = untaggedVlan(value.untagged);
  const name = untagged ? known.get(untagged) : undefined;
  const both = !!untagged && value.tagged !== ALL_VLANS && !!parseVlans(value.tagged)?.has(untagged);
  return (
    <div className="flex flex-col gap-4 border-t border-foreground/[0.08] pt-5">
      <div>
        <label htmlFor="port-untagged" className={fieldLabel}>
          {t("vlans.untaggedField")} <span className={fieldLabelSuffix}>{t("portForm.optional")}</span>
        </label>
        <TextInput
          id="port-untagged"
          aria-label={t("vlans.untaggedField")}
          inputMode="numeric"
          inputClassName="font-mono"
          value={value.untagged}
          onValueChange={(v) => onChange({ ...value, untagged: v })}
          isInvalid={untagged === undefined}
          errorMessage={untagged === undefined ? t("vlans.untaggedInvalid") : undefined}
          endContent={name ? <span className="pe-1 text-xs text-default-500">{name}</span> : undefined}
        />
        {!value.untagged && known.size > 0 && (
          <div className="mt-2">
            <Presets ids={[...known.keys()]} names={known} onPick={(v) => onChange({ ...value, untagged: v })} />
          </div>
        )}
      </div>
      <div className="flex min-w-0 flex-col">
        <span className={fieldLabel}>
          {t("vlans.taggedField")} <span className={fieldLabelSuffix}>{t("portForm.optional")}</span>
        </span>
        <TaggedInput value={value} onChange={onChange} names={known} wan={wan} />
        <div className="mt-2 flex flex-col gap-1 empty:hidden">
          {value.tagged === ALL_VLANS && <p className={hint}>{t("vlans.allHint")}</p>}
          {both && <p className={hint}>{t("vlans.both", { vlan: untagged })}</p>}
          {wan && <p className={hint}>{t("vlans.wan")}</p>}
          {bond && (
            <p className={hint}>
              <Trans
                t={t}
                i18nKey="vlans.lag"
                values={bond}
                components={{ lag: <span className="font-mono text-lag-fg" /> }}
              />
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

type Way = "add" | "remove" | "set";
const WAYS: Way[] = ["add", "remove", "set"];
const NOTHING: VlanDraft = { untagged: "", tagged: "", typed: "", bad: false };

/** The VLANs of the picked ports. Nothing is replaced unseen: an untagged
 *  one that differs stays until it is typed over or cleared, the tagged ones
 *  are added or taken off unless "Set" is picked, and a line says what
 *  Apply will do. */
export function PortsVlans({ a, ports: picked, names, canWrite }: { a: ApplianceOverview; ports: OverviewPort[]; names: VlanNames; canWrite: boolean }) {
  const { t } = useTranslation("appliances");
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(NOTHING);
  // What was typed in the untagged field, "" to clear it, and for which
  // ports: with others picked it would overwrite a VLAN nobody has seen.
  const [typed, setTyped] = useState<{ ports: string; untagged: string } | null>(null);
  const [way, setWay] = useState<Way>("add");

  // A LAG's ports have the same VLANs: one of them brings the others.
  const bonds = new Set(picked.map((p) => p.bond_id).filter(Boolean));
  const brought = a.ports.filter((p) => p.bond_id && bonds.has(p.bond_id) && !picked.some((x) => x.id === p.id));
  const ports = [...picked, ...brought].filter((p) => takesVlans(a.managed, p));
  const count = ports.length;
  const wan = ports.some((p) => p.role === "wan");
  const known = wan ? NO_VLAN_NAMES : names;

  const before = new Set(ports.map((p) => p.untagged_vlan ?? null));
  const differ = before.size > 1;
  const shared = differ ? "" : ([...before][0]?.toString() ?? "");
  const selection = ports.map((p) => p.id).sort().join();
  const touched = typed?.ports === selection;
  const shown = touched ? typed.untagged : shared;
  const untagged = untaggedVlan(shown);
  const changesUntagged = touched && (differ || shown.trim() !== shared);

  const what = vlanWrite({ ...draft, untagged: shown });
  const list = what?.tagged_vlans ?? "";
  const changesTagged = list !== "" || (way === "set" && ports.some((p) => p.tagged_vlans));

  const save = useMutation({
    mutationFn: () =>
      updatePortsVlans(a.id, {
        port_ids: ports.map((p) => p.id),
        ...(changesUntagged ? { untagged_vlan: what!.untagged_vlan } : {}),
        ...(!changesTagged ? {} : way === "add" ? { add_tagged: list } : way === "remove" ? { remove_tagged: list } : { tagged_vlans: list || null }),
      }),
    onSuccess: () => {
      setDraft(NOTHING);
      setTyped(null);
      setWay("add");
      invalidateWiring(queryClient);
    },
  });

  if (count === 0) return null;
  return (
    <div className="flex flex-col gap-3 border-t border-foreground/[0.08] pt-3">
      <span className={eyebrow}>{t("vlans.group.title")}</span>
      {brought.length > 0 && <p className={hint}>{t("vlans.group.lagToo", { ports: brought.map((p) => portName(p, a.kind)).join(", ") })}</p>}
      <div>
        <label htmlFor="ports-untagged" className={fieldLabel}>
          {t("vlans.untaggedField")}
        </label>
        <TextInput
          id="ports-untagged"
          size="sm"
          aria-label={t("vlans.untaggedField")}
          inputMode="numeric"
          inputClassName="font-mono"
          isDisabled={!canWrite}
          value={shown}
          // Emptied where they differ is "never mind", not "clear them all":
          // that has its own button.
          onValueChange={(v) => setTyped(differ && v === "" ? null : { ports: selection, untagged: v })}
          placeholder={differ && !touched ? t("vlans.group.differ") : "—"}
          isInvalid={untagged === undefined}
          errorMessage={untagged === undefined ? t("vlans.untaggedInvalid") : undefined}
          endContent={untagged && known.get(untagged) ? <span className="pe-1 text-xs text-default-500">{known.get(untagged)}</span> : undefined}
        />
        {!shown && (differ || changesUntagged) && (
          <p className={cn(hint, "mt-1.5")}>
            {changesUntagged ? (
              t("vlans.group.clears", { count })
            ) : (
              <>
                {t("vlans.group.leftAlone")}{" "}
                {canWrite && (
                  <button
                    type="button"
                    className="text-link hover:underline"
                    onClick={() => setTyped({ ports: selection, untagged: "" })}
                  >
                    {t("vlans.group.clearAll", { count })}
                  </button>
                )}
              </>
            )}
          </p>
        )}
      </div>
      {canWrite && (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className={cn(fieldLabel, "!mb-0")}>{t("vlans.taggedField")}</span>
            <Segmented
              size="sm"
              label={t("vlans.taggedField")}
              value={way}
              onChange={setWay}
              options={WAYS.map((id) => ({ id, label: t(`vlans.group.way.${id}`) }))}
            />
          </div>
          <TaggedInput value={draft} onChange={setDraft} names={known} wan={wan} />
          {what && changesTagged && (
            <p className={hint} aria-live="polite">
              {list ? t(`vlans.group.will.${way}`, { count, list: listText(list, known) }) : t("vlans.group.will.clear", { count })}
            </p>
          )}
        </div>
      )}
      <ReadOnlyTooltip show={!canWrite}>
        <Button
          variant="outline"
          size="sm"
          className="self-end"
          isLoading={save.isPending}
          isDisabled={!canWrite || !what || (!changesUntagged && !changesTagged)}
          onPress={() => save.mutate()}
        >
          {t("selection.apply")}
        </Button>
      </ReadOnlyTooltip>
    </div>
  );
}
