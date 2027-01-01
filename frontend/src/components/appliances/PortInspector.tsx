import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { Cable, Layers, Pencil, Trash2, TriangleAlert, Unplug, Wifi, X, Zap } from "lucide-react";

import { updatePortsDisabled, updatePortsPoe } from "@/api/endpoints/appliances";
import { isCellularMedia, portPoeAllowed, type ApplianceOverview, type OverviewPort, type PathStep, type PoeState, type PortPeer } from "@/api/schemas";
import { invalidateWiring } from "@/components/bonds/wiring";
import { CableEnds } from "@/components/common/PortType";
import { PoeSelect } from "@/components/common/Poe";
import { ApplianceKindIcon, PeerAddressView } from "@/components/appliances/parts";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { EditPathButton } from "@/components/inLine/EditPathModal";
import { PathSteps } from "@/components/inLine/parts";
import { KindIcon } from "@/components/hosts/parts/HostBits";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem } from "@/components/ui/fields";
import { airUplink, isAirPort, peerAddress, peerLabel, radioWifis, peerHidden } from "@/lib/appliances";
import { poeFields, poeLine, poeName, poeShort, poeSupply, shortFrom, suppliesPoe, takesPoe, type PoeSupply } from "@/lib/poe";
import { portName } from "@/lib/ports";
import { uplinkKind, uplinkLine, uplinkRole } from "@/lib/uplinks";
import { cn } from "@/lib/utils";
import type { VlanNames } from "@/lib/vlans";
import { PortsVlans, VlanRows } from "@/components/appliances/PortVlans";
import { eyebrow } from "@/components/common/Section";
import { Chip } from "@/components/common/Chip";
import { HiddenEnd } from "@/components/common/HiddenEnd";

type ApplianceBond = ApplianceOverview["bonds"][number];

const peerHref = (peer: PortPeer) => (peer.kind === "host" ? `/hosts/${peer.host_id}` : `/appliances/${peer.appliance_id}`);

/** The far end of a cable, in its entity's colour (the front panel's: hosts
 *  green, appliances orange), linking to its page. */
export function PeerLink({ peer, className }: { peer: PortPeer; className?: string }) {
  return (
    <Link
      to={peerHref(peer)}
      className={cn(
        "inline-flex min-w-0 items-center gap-1.5 font-mono hover:underline",
        peer.kind === "host" ? "text-success-fg" : "text-appliance-fg",
        className
      )}
    >
      {peer.kind === "host"
        ? peer.host_kind && <KindIcon kind={peer.host_kind} size={13} className="shrink-0" />
        : peer.appliance_kind && <ApplianceKindIcon kind={peer.appliance_kind} size={13} />}
      <span className="truncate">{peerLabel(peer)}</span>
    </Link>
  );
}

/** A LAG: its members in order (the first is the primary of an
 *  active-backup), each with what it is cabled to, and what to do with it. */
function BondBox({
  a,
  bond,
  current,
  canWrite,
  onSelectPort,
  onEdit,
  onConnect,
  onDelete,
}: {
  a: ApplianceOverview;
  bond: ApplianceBond;
  current: string;
  canWrite: boolean;
  onSelectPort: (portId: string) => void;
  onEdit: () => void;
  onConnect: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation(["appliances", "common"]);
  const byId = new Map(a.ports.map((p) => [p.id, p]));
  return (
    <div className="flex flex-col gap-2 rounded-2xl border border-lag/30 bg-lag/[0.05] px-3 py-2.5">
      <div className="flex items-baseline gap-2">
        <span className={eyebrow}>LAG</span>
        <span className="min-w-0 truncate font-mono text-sm text-lag-fg">{bond.name}</span>
        <span className="ml-auto shrink-0 font-mono text-[11.5px] text-default-400">{bond.mode}</span>
      </div>
      <ol className="flex flex-col gap-1 text-[12.5px]">
        {bond.member_ids.map((id, i) => {
          const p = byId.get(id);
          if (!p) return null;
          return (
            <li key={id} className="flex min-w-0 items-center gap-2">
              <button
                type="button"
                onClick={() => onSelectPort(id)}
                aria-current={id === current || undefined}
                title={portName(p, a.kind)}
                className={cn(
                  "min-w-[58px] max-w-[45%] shrink-0 truncate text-left font-mono hover:text-foreground",
                  id === current ? "text-foreground" : "text-default-400"
                )}
              >
                {portName(p, a.kind)}
              </button>
              {p.peer ? <PeerLink peer={p.peer} /> : peerHidden(p) ? <HiddenEnd /> : <span className="text-default-400">{t(p.disabled ? "inspector.disabled" : "inspector.free")}</span>}
              {bond.mode === "active-backup" && i === 0 && (
                <Chip uppercase className="ml-auto">
                  {t("inspector.primary")}
                </Chip>
              )}
            </li>
          );
        })}
      </ol>
      <div className="flex flex-wrap gap-2">
        <ReadOnlyTooltip show={!canWrite}>
          <Button variant="outline" size="sm" startContent={<Pencil size={13} />} isDisabled={!canWrite} onPress={onEdit}>
            {t("inspector.editBond")}
          </Button>
        </ReadOnlyTooltip>
        <ReadOnlyTooltip show={!canWrite}>
          <Button variant="outline" size="sm" startContent={<Cable size={13} />} isDisabled={!canWrite} onPress={onConnect}>
            {t("inspector.connectBond")}
          </Button>
        </ReadOnlyTooltip>
        <ReadOnlyTooltip show={!canWrite}>
          <Button variant="danger-soft" size="sm" startContent={<Trash2 size={13} />} isDisabled={!canWrite} onPress={onDelete}>
            {t("inspector.deleteBond")}
          </Button>
        </ReadOnlyTooltip>
      </div>
    </div>
  );
}

/** An access point at the other end of a wireless uplink (#580). */
export function AirLink({ ap, className }: { ap: { id: string; name: string }; className?: string }) {
  return (
    <Link to={`/appliances/${ap.id}`} className={cn("inline-flex min-w-0 items-center gap-1.5 font-mono text-appliance-fg hover:underline", className)}>
      <Wifi size={13} aria-hidden className="shrink-0 text-appliance" />
      <span className="truncate">{ap.name}</span>
    </Link>
  );
}

/** The radio, opened from its badge on the front panel (#630): what it
 *  broadcasts, and how many recorded clients are on each. */
export function RadioInspector({
  a,
  canWrite,
  onClose,
  onEdit,
}: {
  a: ApplianceOverview;
  canWrite: boolean;
  onClose: () => void;
  onEdit?: () => void;
}) {
  const { t } = useTranslation(["appliances", "common"]);
  const wifis = radioWifis(a);
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-[18px] border border-foreground/[0.08] bg-content1 p-3.5">
      <div className="flex items-center gap-2">
        <Wifi size={18} aria-hidden className="shrink-0 text-appliance" />
        <h3 className="min-w-0 font-semibold">{t(a.kind === "ap" ? "radio.title" : "form.integratedAp.title")}</h3>
        <Button size="sm" variant="ghost" isIconOnly aria-label={t("radio.close")} className="ml-auto shrink-0 text-default-400" onPress={onClose}>
          <X size={14} />
        </Button>
      </div>
      {wifis.length > 0 ? (
        <ul className="flex flex-col gap-1.5 text-[12.5px]">
          {wifis.map((w) => (
            <li key={w.id} className="flex min-w-0 items-baseline gap-2.5">
              <Link to={`/wifis/${w.id}`} className="min-w-0 truncate font-mono hover:underline" title={w.name}>
                {w.name}
              </Link>
              <span className="ml-auto shrink-0 tabular-nums text-default-400">{t("radio.clients", { count: w.clients })}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[12.5px] text-default-400">{t("radio.none")}</p>
      )}
      {canWrite && (
        <Button variant="outline" size="sm" className="self-start" startContent={<Pencil size={13} />} isDisabled={!onEdit} onPress={onEdit}>
          {t("radio.edit")}
        </Button>
      )}
    </div>
  );
}

/** How the cable powers the device at one of its ends (#583). */
function PoeLine({ state, text }: { state: PoeState; text: string }) {
  const Icon = state === "short" ? TriangleAlert : Zap;
  return (
    <span
      className={cn(
        "mt-1.5 flex items-start gap-1.5 border-t border-foreground/[0.08] pt-1.5 font-sans text-[12.5px]",
        state === "short" ? "text-danger" : state === "powered" ? "text-warning" : "text-default-500"
      )}
    >
      <Icon size={12} fill={state === "powered" ? "currentColor" : "none"} className="mt-[3px] shrink-0" aria-hidden />
      {text}
    </span>
  );
}

/** What a cable or a line passes through (#749), under what it goes to. */
function Through({ path }: { path: PathStep[] }) {
  const { t } = useTranslation("inLine");
  if (!path.length) return null;
  return (
    <div className="mt-1.5 border-t border-foreground/[0.08] pt-2 font-sans">
      <span className={eyebrow}>{t("path.through")}</span>
      <PathSteps path={path} className="mt-1" />
    </div>
  );
}

/** "Edit path", for the port's cable or for its line: with both, one each. */
function PortPathButton({ a, port, line, canWrite }: { a: ApplianceOverview; port: OverviewPort; line: boolean; canWrite: boolean }) {
  const { t } = useTranslation("inLine");
  return (
    <EditPathButton
      label={t(line && port.peer ? "path.editLine" : "path.edit")}
      canWrite={canWrite}
      target={{
        end: { line, appliance_id: a.id, port_id: port.id },
        path: line ? (port.uplink?.path ?? []) : port.path,
        site: a.site_id,
        from: a.name,
        context: `${a.name} · ${portName(port, a.kind, { lower: true })} → ${line ? uplinkKind(port.uplink!) : peerLabel(port.peer!)}`,
      }}
    />
  );
}

/** The selected port: what it is, its LAG, and what is on the other end. */
export function PortInspector({
  a,
  port,
  vlanNames,
  canWrite,
  onClose,
  onEdit,
  onConnect,
  onDisconnect,
  onSelectPort,
  onEditBond,
  onConnectBond,
  onDeleteBond,
}: {
  a: ApplianceOverview;
  port: OverviewPort | null;
  vlanNames: VlanNames;
  canWrite: boolean;
  onClose: () => void;
  onEdit: () => void;
  onConnect: () => void;
  onDisconnect: () => void;
  /** Open another port here (a bond member). */
  onSelectPort: (portId: string) => void;
  onEditBond: (bond: ApplianceBond) => void;
  onConnectBond: (bond: ApplianceBond) => void;
  onDeleteBond: (bond: ApplianceBond) => void;
}) {
  const { t } = useTranslation(["appliances", "common"]);
  if (!port) {
    return (
      <div className="flex min-h-[140px] flex-col items-center justify-center gap-1 rounded-[18px] border border-dashed border-foreground/[0.1] p-4 text-center text-[12.5px] text-default-400">
        <Cable size={18} aria-hidden className="mb-1" />
        {t("inspector.empty")}
        <span>{t("inspector.emptyHint")}</span>
      </div>
    );
  }
  const bond = port.bond_id ? a.bonds.find((b) => b.id === port.bond_id) : undefined;
  const peer = port.peer;
  const addr = peer ? peerAddress(peer) : null;
  const need = takesPoe(a, port);
  const air = isAirPort(a, port) ? airUplink(a) : null;
  const kv = "grid grid-cols-[72px_minmax(0,1fr)] gap-x-2.5 gap-y-1.5 text-[12.5px]";
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-[18px] border border-foreground/[0.08] bg-content1 p-3.5">
      <div className="flex items-center gap-2">
        <h3 className="truncate font-mono text-lg font-semibold">{portName(port, a.kind)}</h3>
        {port.role !== "access" && (
          <Chip mono uppercase>
            {port.role}
          </Chip>
        )}
        {port.disabled && <Chip uppercase>{t("inspector.disabled")}</Chip>}
        <Button size="sm" variant="ghost" isIconOnly aria-label={t("inspector.closePort")} className="ml-auto text-default-400" onPress={onClose}>
          <X size={14} />
        </Button>
      </div>
      <div className={kv}>
        <span className="text-default-400">{t("inspector.media")}</span>
        <span className="font-mono">{[port.media, port.speed].filter(Boolean).join(" · ") || "—"}</span>
        <span className="text-default-400">PoE</span>
        {/* A port takes PoE or supplies it, never both (#634). */}
        <span className={need || port.poe ? "font-mono" : undefined}>
          {need
            ? t("common:poe.needs", { need: poeName(need) })
            : suppliesPoe(port, a.kind)
              ? poeLine(poeSupply(port), true)
              : t("inspector.no")}
        </span>
        <VlanRows managed={a.managed} port={port} names={vlanNames} />
      </div>
      {port.uplink && (
        <div className="flex flex-col gap-0.5 rounded-2xl border border-foreground/[0.1] px-3 py-2.5 text-[12.5px]">
          <span className={eyebrow}>
            {t("inspector.uplink")} · {uplinkRole(port.uplink)}
          </span>
          <span className="font-mono">{uplinkLine(port.uplink)}</span>
          <Through path={port.uplink.path} />
        </div>
      )}
      {air ? (
        <div className="flex flex-col gap-0.5 rounded-2xl border border-dashed border-appliance/50 bg-appliance/[0.06] px-3 py-2.5 text-[12.5px]">
          <span className={eyebrow}>{t("inspector.connectedAirTo")}</span>
          <AirLink ap={air} className="text-sm" />
        </div>
      ) : peer ? (
        <div
          className={cn(
            "flex flex-col gap-0.5 rounded-2xl border px-3 py-2.5 font-mono text-[12.5px]",
            peer.kind === "host" ? "border-success/30 bg-success/[0.06]" : "border-appliance/30 bg-appliance/[0.06]"
          )}
        >
          <span className={`font-sans ${eyebrow}`}>{t("inspector.connectedTo")}</span>
          <PeerLink peer={peer} className="text-sm" />
          {((addr && addr.kind !== "none") || peer.bond_name) && (
            <span className="text-default-400">
              <PeerAddressView address={addr} />
              {peer.bond_name && ` (${peer.bond_name})`}
            </span>
          )}
          <CableEnds own={port} far={peer} speed={port.link_speed ?? null} className="my-1" />
          <Through path={port.path} />
          {port.poe_out && peer.poe_needed && (
            <PoeLine
              state={port.poe_out}
              text={
                port.poe_out === "powered"
                  ? t("common:poe.poweredByPort")
                  : port.poe_out === "short"
                    ? t("common:poe.shortHere", poeShort(peer.poe_needed, port.poe_standard ?? "unknown"))
                    : t("common:poe.noneHere")
              }
            />
          )}
          {port.poe_in && need && (
            <PoeLine
              state={port.poe_in}
              text={
                port.poe_in === "powered"
                  ? port.poe_injector
                    ? t("common:poe.poweredByInjector", { standard: poeName(port.poe_injector.poe_standard ?? "unknown") })
                    : t("common:poe.poweredByCable")
                  : port.poe_in === "short"
                    ? shortFrom(need, port.poe_injector, peer.port_poe_standard)
                    : t("common:poe.noneThere")
              }
            />
          )}
        </div>
      ) : peerHidden(port) ? (
        <div className="flex flex-col gap-0.5 rounded-2xl border border-foreground/[0.12] px-3 py-2.5 text-[12.5px]">
          <span className={eyebrow}>{t("inspector.connectedTo")}</span>
          <HiddenEnd className="text-sm" />
        </div>
      ) : (
        // On its Internet line, it is not free (#522): only the cable to the
        // modem is missing, and nothing asks for one. With a path (#749) it isn't.
        !port.uplink?.path.length && <p className="text-[12.5px] text-default-400">{t(port.uplink ? "inspector.onLineNoCable" : port.disabled ? "inspector.disabledLine" : "inspector.freeLine")}</p>
      )}
      <div className="flex flex-wrap gap-2">
        <ReadOnlyTooltip show={!canWrite}>
          <Button variant="outline" size="sm" startContent={<Pencil size={13} />} isDisabled={!canWrite} onPress={onEdit}>
            {t("inspector.editPort")}
          </Button>
        </ReadOnlyTooltip>
        <ReadOnlyTooltip show={!canWrite || peerHidden(port)}>
          {peer || air || peerHidden(port) ? (
            <Button variant="outline" size="sm" startContent={<Unplug size={13} />} isDisabled={!canWrite || peerHidden(port)} onPress={onDisconnect}>
              {t("common:actions.disconnect")}
            </Button>
          ) : (
            <Button variant="outline" size="sm" startContent={<Cable size={13} />} isDisabled={!canWrite} onPress={onConnect}>
              {t("common:actions.connect")}
            </Button>
          )}
        </ReadOnlyTooltip>
        {peer && <PortPathButton key={`cable-${port.id}`} a={a} port={port} line={false} canWrite={canWrite} />}
        {port.uplink && !isCellularMedia(port.media) && <PortPathButton key={`line-${port.id}`} a={a} port={port} line canWrite={canWrite} />}
      </div>
      {bond && (
        <BondBox
          a={a}
          bond={bond}
          current={port.id}
          canWrite={canWrite}
          onSelectPort={onSelectPort}
          onEdit={() => onEditBond(bond)}
          onConnect={() => onConnectBond(bond)}
          onDelete={() => onDeleteBond(bond)}
        />
      )}
    </div>
  );
}

/** The PoE of the picked ports, set together (#583): starts on what they
 *  share, or on nothing when they differ. */
function PortsPoe({ a, ports, canWrite }: { a: ApplianceOverview; ports: OverviewPort[]; canWrite: boolean }) {
  const { t } = useTranslation(["appliances", "common"]);
  const queryClient = useQueryClient();
  const supplies = new Set(ports.map(poeSupply));
  const shared = supplies.size === 1 ? [...supplies][0] : null;
  const [picked, setPicked] = useState<PoeSupply | null>(null);
  const value = picked ?? shared;
  const copperOnly = !!value && value !== "none" && ports.some((p) => !portPoeAllowed(p.media));
  const takes = !!value && value !== "none" && a.kind !== "ap" && ports.some((p) => p.poe_needed);
  const save = useMutation({
    mutationFn: (v: PoeSupply) => updatePortsPoe(a.id, { port_ids: ports.map((p) => p.id), ...poeFields(v) }),
    onSuccess: () => {
      setPicked(null);
      invalidateWiring(queryClient);
    },
  });
  return (
    <div className="flex flex-col gap-1.5 border-t border-foreground/[0.08] pt-3">
      <span className={eyebrow}>{t("selection.poe")}</span>
      <div className="flex items-center gap-2">
        <PoeSelect
          size="sm"
          aria-label={t("selection.poe")}
          value={value}
          onChange={setPicked}
          isDisabled={!canWrite}
          className="min-w-0 flex-1"
        />
        <ReadOnlyTooltip show={!canWrite}>
          <Button
            variant="outline"
            size="sm"
            isLoading={save.isPending}
            isDisabled={!canWrite || !value || value === shared || copperOnly || takes}
            onPress={() => value && save.mutate(value)}
          >
            {t("selection.apply")}
          </Button>
        </ReadOnlyTooltip>
      </div>
      {(copperOnly || takes) && (
        <p className="text-[11px] text-default-500">{t(copperOnly ? "portForm.poeCopperOnly" : "selection.poeTakes")}</p>
      )}
    </div>
  );
}

/** Whether the picked ports are turned off on the device, set together (#707). */
function PortsState({ a, ports, canWrite }: { a: ApplianceOverview; ports: OverviewPort[]; canWrite: boolean }) {
  const { t } = useTranslation(["appliances", "common"]);
  const queryClient = useQueryClient();
  const off = ports.filter((p) => p.disabled).length;
  const shared = off === 0 ? "enabled" : off === ports.length ? "disabled" : null;
  const [picked, setPicked] = useState<"enabled" | "disabled" | null>(null);
  const value = picked ?? shared;
  const save = useMutation({
    mutationFn: (disabled: boolean) => updatePortsDisabled(a.id, { port_ids: ports.map((p) => p.id), disabled }),
    onSuccess: () => {
      setPicked(null);
      invalidateWiring(queryClient);
    },
  });
  return (
    <div className="flex flex-col gap-1.5 border-t border-foreground/[0.08] pt-3">
      <span className={eyebrow}>{t("selection.state")}</span>
      <div className="flex items-center gap-2">
        <SelectInput
          size="sm"
          aria-label={t("selection.state")}
          value={value}
          onChange={(k) => k != null && setPicked(k === "disabled" ? "disabled" : "enabled")}
          isDisabled={!canWrite}
          placeholder="—"
          className="min-w-0 flex-1"
        >
          <SelectItem id="enabled" textValue={t("common:states.enabled")} />
          <SelectItem id="disabled" textValue={t("common:states.disabled")} />
        </SelectInput>
        <ReadOnlyTooltip show={!canWrite}>
          <Button
            variant="outline"
            size="sm"
            isLoading={save.isPending}
            isDisabled={!canWrite || !value || value === shared}
            onPress={() => value && save.mutate(value === "disabled")}
          >
            {t("selection.apply")}
          </Button>
        </ReadOnlyTooltip>
      </div>
    </div>
  );
}

/** Two or more ports picked (shift-click, or "Select ports"): their order is
 *  the bond's member order, the first one the primary of an active-backup. */
export function SelectionInspector({
  a,
  ids,
  vlanNames,
  canWrite,
  onClear,
  onRemove,
  onBond,
}: {
  a: ApplianceOverview;
  ids: string[];
  vlanNames: VlanNames;
  canWrite: boolean;
  onClear: () => void;
  onRemove: (portId: string) => void;
  onBond: () => void;
}) {
  const { t } = useTranslation(["appliances", "common"]);
  const byId = new Map(a.ports.map((p) => [p.id, p]));
  const picked = ids.map((id) => byId.get(id)).filter((p): p is OverviewPort => !!p);
  const bonded = picked.filter((p) => p.bond_id);
  const bondName = (p: OverviewPort) => a.bonds.find((b) => b.id === p.bond_id)?.name ?? t("selection.aBond");
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-[18px] border border-foreground/[0.08] bg-content1 p-3.5">
      <div className="flex items-center gap-2">
        <h3 className="text-lg font-semibold">{t("selection.title", { count: picked.length })}</h3>
        <Button size="sm" variant="ghost" isIconOnly aria-label={t("selection.clear")} className="ml-auto text-default-400" onPress={onClear}>
          <X size={14} />
        </Button>
      </div>
      <ol className="flex flex-col gap-1 text-[12.5px]">
        {picked.map((p, i) => (
          <li key={p.id} className="flex min-w-0 items-center gap-2">
            <span className="w-4 shrink-0 text-right font-mono text-default-400">{i + 1}</span>
            <span title={portName(p, a.kind)} className="min-w-[58px] max-w-[45%] shrink-0 truncate font-mono">
              {portName(p, a.kind)}
            </span>
            {p.bond_id ? (
              <Chip mono tone="lag">
                {bondName(p)}
              </Chip>
            ) : p.peer ? (
              <PeerLink peer={p.peer} />
            ) : peerHidden(p) ? (
              <HiddenEnd />
            ) : (
              <span className="text-default-400">{t(p.disabled ? "inspector.disabled" : "inspector.free")}</span>
            )}
            <button
              type="button"
              aria-label={t("selection.unselect", { port: portName(p, a.kind) })}
              onClick={() => onRemove(p.id)}
              className="ml-auto shrink-0 text-default-400 hover:text-foreground"
            >
              <X size={12} />
            </button>
          </li>
        ))}
      </ol>
      {bonded.length > 0 ? (
        <p className="text-[12.5px] text-warning">
          {t("selection.oneBond", {
            list: bonded.map((p) => t("selection.alreadyIn", { port: portName(p, a.kind), bond: bondName(p) })).join("; "),
          })}
        </p>
      ) : (
        <p className="text-[12.5px] text-default-400">{t("selection.order")}</p>
      )}
      <ReadOnlyTooltip show={!canWrite}>
        <Button
          variant="primary"
          size="sm"
          startContent={<Layers size={13} />}
          isDisabled={!canWrite || bonded.length > 0}
          onPress={onBond}
          className="self-start"
        >
          {t("selection.bond", { count: picked.length })}
        </Button>
      </ReadOnlyTooltip>
      <PortsState a={a} ports={picked} canWrite={canWrite} />
      <PortsPoe a={a} ports={picked} canWrite={canWrite} />
      <PortsVlans a={a} ports={picked} names={vlanNames} canWrite={canWrite} />
    </div>
  );
}
