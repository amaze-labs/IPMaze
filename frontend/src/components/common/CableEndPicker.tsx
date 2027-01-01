import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";

import { applianceOverviewKey, getApplianceOverview } from "@/api/endpoints/appliances";
import type { Choice, OverviewPort } from "@/api/schemas";
import { FrontPanel } from "@/components/appliances/FrontPanel";
import { KIND_LABEL } from "@/components/appliances/parts";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { CableEnds, PortTypeSpeed, type CableEnd } from "@/components/common/PortType";
import { isDown, useChoices } from "@/components/common/useChoices";
import { ToggleSwitch, fieldLabel, nothingToOffer } from "@/components/ui/fields";
import { locale } from "@/i18n";
import { isAirPort, portInUse } from "@/lib/appliances";
import { interfaceWhere, ownedName } from "@/lib/choices";
import { mediaFit, typeAndSpeed } from "@/lib/portMedia";
import { portName } from "@/lib/ports";

/*
 * The far end of a new cable, picked the same way from both connect dialogs
 * (#726): `HostInterfacePicker` or `AppliancePortPicker`. `own` is the end
 * the dialog was opened on, `from` its id: the API says what can be cabled to
 * it (#752). Only what takes its plug is offered (`mediaFit`, and the API's
 * twin of it), a type not recorded included, until "Show all ports" is on;
 * with no type on `own` there is nothing to filter by, and no switch.
 */

/** The end the cable starts from. */
export type CableFrom = { interface_id: string } | { port_id: string };

/** Not while its dialog closes: the end is gone by then. */
const hasEnd = (from: CableFrom) => Object.values(from).some(Boolean);

/** The switch, and what is offered with it on or off. */
function useOffered<T extends { id: string } & CableEnd>(own: CableEnd, free: T[], pickedId: string, onPick: (id: string) => void) {
  const isOther = (it: T) => mediaFit(own.media, it.media) === "other";
  const picked = free.find((it) => it.id === pickedId);
  // Mounted again with one of another type picked, the switch is still on.
  const [showAll, setShowAll] = useState(() => !!picked && isOther(picked));
  const others = free.filter(isOther);
  const fitting = free.filter((it) => !isOther(it));
  return {
    isOther,
    picked,
    others,
    fitting,
    offered: showAll ? [...fitting, ...others] : fitting,
    showAll,
    setShowAll: (on: boolean) => {
      setShowAll(on);
      if (!on && picked && isOther(picked)) onPick("");
    },
  };
}

function ShowAllPorts({ own, value, onChange }: { own: CableEnd; value: boolean; onChange: (on: boolean) => void }) {
  const { t } = useTranslation("common");
  const hint = useId();
  if (!own.media) return null;
  return (
    <div className="flex pl-1 items-center justify-between gap-4">
      <div className="min-w-0">
        <p className="text-sm">{t("cable.showAll")}</p>
        <p id={hint} className="text-xs text-default-500">
          {t("cable.showAllHint")}
        </p>
      </div>
      <ToggleSwitch isSelected={value} onValueChange={onChange} aria-label={t("cable.showAll")} aria-describedby={hint} />
    </div>
  );
}

function NothingFits({ title, children }: { title: string; children?: string }) {
  return (
    <div className="rounded-xl border border-dashed border-foreground/15 px-4 py-5 text-center">
      <p className="text-sm font-medium">{title}</p>
      {children && <p className="mt-1 text-xs text-default-500">{children}</p>}
    </div>
  );
}

const typesOf = (items: CableEnd[]) =>
  new Intl.ListFormat(locale(), { type: "conjunction" }).format([...new Set(items.map((it) => it.media!))]);

export function HostInterfacePicker({
  own,
  from,
  value,
  onChange,
  label,
  placeholder,
  emptyPlaceholder,
}: {
  own: CableEnd;
  from: CableFrom;
  value: string;
  onChange: (id: string) => void;
  label: string;
  placeholder: string;
  emptyPlaceholder: string;
}) {
  const { t } = useTranslation("common");
  const id = useId();
  const [all, setAll] = useState(false);
  // One of another type stays picked whatever the switch says: it is on then.
  const [otherPicked, setOtherPicked] = useState(false);
  const showAll = all || otherPicked;
  const { items, get, remote } = useChoices("interface", from, { value, label: ownedName, all: showAll, enabled: hasEnd(from) });
  const picked = get(value);
  if (!!picked?.other !== otherPicked) setOtherPicked(!!picked?.other);
  return (
    <div className="flex flex-col gap-4">
      <div>
        <label htmlFor={id} className={fieldLabel}>
          {label}
        </label>
        {!items.length && own.media && !showAll && nothingToOffer(remote) ? (
          <NothingFits title={t("cable.noInterfaceFits", { media: own.media })} />
        ) : (
          <EntityAutocomplete<Choice>
            id={id}
            ariaLabel={label}
            items={items}
            remote={remote}
            value={value}
            onChange={(next) => onChange(next ?? "")}
            getKey={(c) => c.id}
            searchText={(c) => `${ownedName(c)} ${interfaceWhere(c)} ${c.media ?? ""}`}
            getLabel={ownedName}
            inputClassName="font-mono"
            getTitle={(c) => <span className="font-mono">{ownedName(c)}</span>}
            getDescription={(c) => <span className="font-mono">{interfaceWhere(c)}</span>}
            getEndContent={(c) => <PortTypeSpeed media={c.media} speed={c.speed} other={c.other} dash />}
            getGroup={(c) => (c.other ? t("cable.otherTypes") : null)}
            placeholder={placeholder}
            emptyPlaceholder={emptyPlaceholder}
          />
        )}
      </div>
      <ShowAllPorts
        own={own}
        value={showAll}
        onChange={(on) => {
          setAll(on);
          if (!on && picked?.other) onChange("");
        }}
      />
      {picked && <CableEnds own={own} far={picked} className="pl-1" />}
    </div>
  );
}

export function AppliancePortPicker({
  own,
  from,
  applianceId,
  portId,
  onChange,
  emptyPlaceholder,
}: {
  own: CableEnd;
  from: CableFrom;
  applianceId: string;
  portId: string;
  onChange: (applianceId: string, portId: string) => void;
  emptyPlaceholder: string;
}) {
  const { t } = useTranslation(["common", "appliances"]);
  const id = useId();
  const { items, get, remote } = useChoices("appliance", from, { value: applianceId, label: (c) => c.name, enabled: hasEnd(from) });
  const picked = get(applianceId);
  return (
    <div className="flex flex-col gap-4">
      <div>
        <label htmlFor={id} className={fieldLabel}>
          {t("fields.appliance")}
        </label>
        <EntityAutocomplete<Choice>
          id={id}
          ariaLabel={t("fields.appliance")}
          items={items}
          remote={remote}
          value={applianceId}
          onChange={(next) => onChange(next ?? "", "")}
          getKey={(a) => a.id}
          searchText={(a) => a.name}
          inputClassName="font-mono"
          getTitle={(a) => <span className="font-mono">{a.name}</span>}
          getDescription={(a) => a.type && KIND_LABEL[a.type as keyof typeof KIND_LABEL]}
          placeholder={t("cable.selectAppliance")}
          emptyPlaceholder={emptyPlaceholder}
        />
      </div>
      {picked && (
        <PortPicker
          key={picked.id}
          own={own}
          from={from}
          appliance={picked}
          value={portId}
          onChange={(next) => onChange(picked.id, next)}
        />
      )}
    </div>
  );
}

/** One of an appliance's ports, on its front panel. */
function PortPicker({
  own,
  from,
  appliance,
  value,
  onChange,
}: {
  own: CableEnd;
  from: CableFrom;
  appliance: Choice;
  value: string;
  onChange: (id: string) => void;
}) {
  const { t } = useTranslation(["common", "layout"]);
  const id = useId();
  const { data: panel, error } = useQuery({
    queryKey: applianceOverviewKey(appliance.id),
    queryFn: () => getApplianceOverview(appliance.id),
    refetchOnMount: "always",
  });
  const ports = panel?.ports ?? [];
  // One on its Internet line is in use with no cable of ours (#522), and the
  // uplink of an access point over the air takes none (#580).
  const free = ports.filter((p) => !portInUse(p) && !isAirPort(panel!, p) && !("port_id" in from && from.port_id === p.id));
  const { picked, others, fitting, offered, showAll, setShowAll } = useOffered(own, free, value, onChange);
  // One turned off on the device (#707) takes a cable all the same: offered,
  // said, and not counted as free.
  const off = offered.filter((p) => p.disabled).length;
  const enabled = (list: OverviewPort[]) => list.filter((p) => !p.disabled).length;
  const offeredIds = new Set(offered.map((p) => p.id));
  const name = (p: OverviewPort) => portName(p, panel?.kind);

  return (
    <div className="flex flex-col gap-4">
      <div role="group" aria-labelledby={id}>
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span id={id} className={fieldLabel}>
            {t("fields.port")}
          </span>
          {offered.length > 0 && (
            <span className="text-xs text-default-500">
              {own.media
                ? t("cable.fitCount", { count: enabled(fitting), media: own.media })
                : t("cable.freeCount", { count: enabled(free) })}
              {off > 0 && ` · ${t("cable.disabledCount", { count: off })}`}
            </span>
          )}
        </div>
        {!panel ? (
          <p className="text-sm text-default-500">
            {error ? t(isDown(error) ? "layout:picker.needsConnection" : "layout:picker.failed") : t("states.loading")}
          </p>
        ) : !offered.length ? (
          others.length ? (
            <NothingFits title={t("cable.noPortFits", { name: appliance.name, media: own.media })}>
              {t("cable.otherPortsFree", { count: others.length, types: typesOf(others) })}
            </NothingFits>
          ) : (
            <NothingFits title={t("cable.noPortFree", { name: appliance.name })} />
          )
        ) : (
          <>
            <FrontPanel
              appliance={panel}
              usable={(p) => offeredIds.has(p.id)}
              selectedIds={new Set(value ? [value] : [])}
              onSelect={(p) => onChange(p.id === value ? "" : p.id)}
            />
            <div className="mt-2 flex pl-1 flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs text-default-500">
              <span>{offered.length < ports.length && t(offered.length < free.length ? "cable.dimmed" : "cable.dimmedInUse")}</span>
              {picked && (
                <span className="font-mono tabular-nums" aria-live="polite">
                  {[name(picked), typeAndSpeed(picked.media, picked.speed)].filter(Boolean).join(" · ")}
                </span>
              )}
            </div>
          </>
        )}
      </div>
      {free.length > 0 && <ShowAllPorts own={own} value={showAll} onChange={setShowAll} />}
      {picked && <CableEnds own={own} far={picked} className="pl-1" />}
      {picked?.disabled && (
        <p role="status" className="flex items-start gap-2 pl-1 text-xs text-warning">
          <TriangleAlert size={13} aria-hidden className="mt-0.5 shrink-0" />
          {t("cable.portDisabled", { port: name(picked) })}
        </p>
      )}
    </div>
  );
}
