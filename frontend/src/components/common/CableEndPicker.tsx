import { useCallback, useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";

import { APPLIANCES_OVERVIEW_KEY, listAppliancesOverview } from "@/api/endpoints/appliances";
import type { Addressing, AppliancePort, Network, NetworkAppliance } from "@/api/schemas";
import { FrontPanel } from "@/components/appliances/FrontPanel";
import { KIND_LABEL } from "@/components/appliances/parts";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { CableEnds, PortTypeSpeed, type CableEnd } from "@/components/common/PortType";
import { ToggleSwitch, fieldLabel } from "@/components/ui/fields";
import { locale } from "@/i18n";
import { portInUse } from "@/lib/appliances";
import { mediaFit, typeAndSpeed } from "@/lib/portMedia";
import { portName, printedNumber, rankUnnumbered } from "@/lib/ports";
import { useSubnetPlace } from "@/lib/useSubnetLabel";

/*
 * The far end of a new cable, picked the same way from both connect dialogs
 * (#726): `HostInterfacePicker` or `AppliancePortPicker`. `own` is the end
 * the dialog was opened on. Only what takes its plug is offered (`mediaFit`),
 * a type not recorded included, until "Show all ports" is on; with no type on
 * `own` there is nothing to filter by, and no switch; nor with nothing free.
 */

const byName = (a: string, b: string) => a.localeCompare(b, locale(), { sensitivity: "base", numeric: true });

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

export interface FreeInterface extends CableEnd {
  id: string;
  /** "nas-01 · enp3s0f0" */
  label: string;
  /** Its address and network. */
  where: string;
}

/** What `where` says: the address, "DHCP" or "no address", and the network. */
export function useInterfaceWhere(networks: Network[] | undefined) {
  const { t } = useTranslation("common");
  const subnetPlace = useSubnetPlace();
  return useCallback(
    (i: { ip?: string | null; addressing?: Addressing; network_id?: string | null }) => {
      const net = networks?.find((n) => n.id === i.network_id);
      return [i.ip ?? (i.addressing === "dhcp" ? "DHCP" : t("cable.noAddress")), net?.subnet, net && subnetPlace(net)].filter(Boolean).join(" · ");
    },
    [networks, subnetPlace, t],
  );
}

export function HostInterfacePicker({
  own,
  items,
  value,
  onChange,
  label,
  placeholder,
  emptyPlaceholder,
}: {
  own: CableEnd;
  items: FreeInterface[];
  value: string;
  onChange: (id: string) => void;
  label: string;
  placeholder: string;
  emptyPlaceholder: string;
}) {
  const { t } = useTranslation("common");
  const id = useId();
  const { isOther, picked, others, offered, showAll, setShowAll } = useOffered(own, items, value, onChange);
  return (
    <div className="flex flex-col gap-4">
      <div>
        <label htmlFor={id} className={fieldLabel}>
          {label}
        </label>
        {!offered.length && others.length ? (
          <NothingFits title={t("cable.noInterfaceFits", { media: own.media })}>
            {t("cable.otherInterfacesFree", { count: others.length, types: typesOf(others) })}
          </NothingFits>
        ) : (
          <EntityAutocomplete<FreeInterface>
            id={id}
            ariaLabel={label}
            items={offered}
            value={value}
            onChange={(next) => onChange(next ?? "")}
            getKey={(i) => i.id}
            searchText={(i) => `${i.label} ${i.where} ${i.media ?? ""}`}
            getLabel={(i) => i.label}
            inputClassName="font-mono"
            sortBy={(a, b) => Number(isOther(a)) - Number(isOther(b)) || byName(a.label, b.label)}
            getTitle={(i) => <span className="font-mono">{i.label}</span>}
            getDescription={(i) => <span className="font-mono">{i.where}</span>}
            getEndContent={(i) => <PortTypeSpeed media={i.media} speed={i.speed} other={isOther(i)} dash />}
            getGroup={(i) => (isOther(i) ? t("cable.otherTypes") : null)}
            placeholder={placeholder}
            emptyPlaceholder={emptyPlaceholder}
          />
        )}
      </div>
      {items.length > 0 && <ShowAllPorts own={own} value={showAll} onChange={setShowAll} />}
      {picked && <CableEnds own={own} far={picked} className="pl-1" />}
    </div>
  );
}

export function AppliancePortPicker({
  own,
  appliances,
  takenPortIds,
  applianceId,
  portId,
  onChange,
  emptyPlaceholder,
}: {
  own: CableEnd;
  /** The ones it can be cabled to. */
  appliances: NetworkAppliance[];
  takenPortIds: ReadonlySet<string>;
  applianceId: string;
  portId: string;
  onChange: (applianceId: string, portId: string) => void;
  emptyPlaceholder: string;
}) {
  const { t } = useTranslation(["common", "appliances"]);
  const id = useId();
  return (
    <div className="flex flex-col gap-4">
      <div>
        <label htmlFor={id} className={fieldLabel}>
          {t("fields.appliance")}
        </label>
        <EntityAutocomplete<NetworkAppliance>
          id={id}
          ariaLabel={t("fields.appliance")}
          items={appliances}
          value={applianceId}
          onChange={(next) => onChange(next ?? "", "")}
          getKey={(a) => a.id}
          searchText={(a) => a.name}
          inputClassName="font-mono"
          sortBy={(a, b) => byName(a.name, b.name)}
          getTitle={(a) => <span className="font-mono">{a.name}</span>}
          getDescription={(a) => KIND_LABEL[a.kind]}
          placeholder={t("cable.selectAppliance")}
          emptyPlaceholder={emptyPlaceholder}
        />
      </div>
      {appliances
        .filter((a) => a.id === applianceId)
        .map((a) => (
          <PortPicker
            key={a.id}
            own={own}
            appliance={a}
            takenPortIds={takenPortIds}
            value={portId}
            onChange={(next) => onChange(a.id, next)}
          />
        ))}
    </div>
  );
}

/** One of an appliance's ports, on its front panel; in a list while the
 *  panel can't be drawn. */
function PortPicker({
  own,
  appliance,
  takenPortIds,
  value,
  onChange,
}: {
  own: CableEnd;
  appliance: NetworkAppliance;
  takenPortIds: ReadonlySet<string>;
  value: string;
  onChange: (id: string) => void;
}) {
  const { t } = useTranslation("common");
  const id = useId();
  const overviewQ = useQuery({ queryKey: APPLIANCES_OVERVIEW_KEY, queryFn: listAppliancesOverview, refetchOnMount: "always" });
  const panel = overviewQ.data?.find((a) => a.id === appliance.id);
  const ports = rankUnnumbered(appliance.ports, appliance.kind);
  // One on its Internet line is in use with no cable of ours (#522).
  const inUse = new Set(panel?.ports.filter(portInUse).map((p) => p.id));
  const free = ports.filter((p) => !takenPortIds.has(p.id) && !inUse.has(p.id)).sort((a, b) => a.number - b.number);
  const { isOther, picked, others, fitting, offered, showAll, setShowAll } = useOffered(own, free, value, onChange);
  // One turned off on the device (#707) takes a cable all the same: offered,
  // said, and not counted as free.
  const off = offered.filter((p) => p.disabled).length;
  const enabled = (list: AppliancePort[]) => list.filter((p) => !p.disabled).length;
  const offeredIds = new Set(offered.map((p) => p.id));
  const name = (p: AppliancePort) => portName(p, appliance.kind);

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
        {!offered.length ? (
          others.length ? (
            <NothingFits title={t("cable.noPortFits", { name: appliance.name, media: own.media })}>
              {t("cable.otherPortsFree", { count: others.length, types: typesOf(others) })}
            </NothingFits>
          ) : (
            <NothingFits title={t("cable.noPortFree", { name: appliance.name })} />
          )
        ) : panel?.ports.length ? (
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
        ) : overviewQ.isPending ? (
          <p className="text-sm text-default-500">{t("states.loading")}</p>
        ) : (
          <EntityAutocomplete<AppliancePort>
            ariaLabel={t("fields.port")}
            items={offered}
            value={value}
            onChange={(next) => onChange(next ?? "")}
            getKey={(p) => p.id}
            searchText={(p) => `${name(p)} ${printedNumber(p) ?? ""} ${p.media ?? ""} ${p.role}`}
            getLabel={name}
            getTitle={name}
            getDescription={(p) => [p.role, p.disabled && t("states.disabled")].filter(Boolean).join(" · ")}
            getEndContent={(p) => <PortTypeSpeed media={p.media} speed={p.speed} other={isOther(p)} dash />}
            getGroup={(p) => (isOther(p) ? t("cable.otherTypes") : null)}
            placeholder={t("cable.selectPort")}
          />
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
