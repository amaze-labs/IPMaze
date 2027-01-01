import { useTranslation } from "react-i18next";
import { Plug, Unplug } from "lucide-react";

import type { HostOverview, HostOverviewInterface } from "@/api/schemas";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { EditPathButton } from "@/components/inLine/EditPathModal";
import { Button } from "@/components/ui/Button";
import { wifiConnection } from "@/lib/interfaces";
import { cabledPortName } from "@/lib/ports";
import { uplinkKind } from "@/lib/uplinks";
import { hides } from "@/lib/hidden";

export interface InterfaceActionsProps {
  iface: HostOverviewInterface;
  host: Pick<HostOverview, "id" | "hostname" | "kind" | "site_id">;
  canWrite: boolean;
  onConnect: (iface: HostOverviewInterface) => void;
  /** Its cable (to an appliance port or another host) or its Wi-Fi is to be removed. */
  onDisconnect: (iface: HostOverviewInterface) => void;
  /** One of a VM interface's bridges is to be detached. */
  onDetach: (iface: HostOverviewInterface, bridgeInterfaceId: string) => void;
}

const actionCls = "text-default-400 hover:text-danger";
// In the table the word shows only where there is room for it: the icon alone
// (named by its tooltip) leaves the width to what the interface records.
const wordCls = "@2xl:hidden @6xl:inline";

/**
 * The detail page's wiring actions for one interface — the same set as the
 * editor's: Connect only when it has no cable, Disconnect when it has one
 * (to an appliance or to another host) or is on a Wi-Fi (#204), and a VM interface detaches from
 * each of its bridges and can still be bridged to another (bridges are
 * many-to-many). A bond's device row (bond0) has none: a bond is cabled
 * through its members, and connected to a LAG from the editor's Bonds row.
 * The page asks before anything is removed.
 *
 * Stateless on purpose: `HostInterfacesTable` renders it in both its table
 * and its row layout, so it must not hold state of its own.
 */
export function InterfaceActions({ iface, host, canWrite, onConnect, onDisconnect, onDetach }: InterfaceActionsProps) {
  const { t } = useTranslation(["hosts", "common", "inLine"]);
  if (iface.represents_bond_id) return null;

  const connectLabel = t("detail.actions.connectAria", { name: iface.label });
  const connect = (
    <ReadOnlyTooltip show={!canWrite}>
      <span title={connectLabel} className="inline-flex">
        <Button
          size="sm"
          variant="outline"
          isDisabled={!canWrite}
          startContent={<Plug size={12} />}
          onPress={() => onConnect(iface)}
          aria-label={connectLabel}
        >
          <span className={wordCls}>{t("common:actions.connect")}</span>
        </Button>
      </span>
    </ReadOnlyTooltip>
  );

  const c = iface.cabled_to;
  // What its cable passes through, or its Internet line (#749).
  const pathButton = (line: boolean, to: string) => (
    <EditPathButton
      icon
      wordClass="@2xl:hidden"
      label={t("inLine:path.edit")}
      canWrite={canWrite}
      target={{
        end: { line, host_id: host.id, interface_id: iface.id },
        path: line ? iface.uplink!.path : iface.path,
        site: iface.network?.site_id ?? host.site_id,
        from: host.hostname,
        context: `${host.hostname} · ${iface.label} → ${to}`,
      }}
    />
  );
  if (c || iface.wifi) {
    const peer = !c
      ? t("detail.actions.peerWifi", { conn: wifiConnection(iface.wifi!) })
      : c.kind === "host"
        ? `${c.hostname ?? t("detail.actions.fallbackHost")} · ${c.interface ?? t("detail.actions.fallbackInterface")}`
        : `${c.appliance_name ?? t("detail.actions.fallbackAppliance")}${c.port_number !== null ? ` · ${cabledPortName(c, { lower: true })}` : ""}`;
    const label = t("detail.actions.disconnectAria", { name: iface.label, peer });
    return (
      <span className="inline-flex items-center justify-end gap-1">
        {c && pathButton(false, peer)}
        <ReadOnlyTooltip show={!canWrite}>
          <span title={label} className="inline-flex">
            <Button
              size="sm"
              variant="ghost"
              aria-label={label}
              className={actionCls}
              isDisabled={!canWrite}
              onPress={() => onDisconnect(iface)}
              startContent={<Unplug size={13} />}
            >
              <span className={wordCls}>{t("common:actions.disconnect")}</span>
            </Button>
          </span>
        </ReadOnlyTooltip>
      </span>
    );
  }

  // Its cable goes where this access doesn't see (#742): it can't be pulled from here.
  if (hides(iface, "cabled_to")) {
    const label = t("detail.actions.disconnectAria", { name: iface.label, peer: t("common:cantSee") });
    return (
      <ReadOnlyTooltip show>
        <Button size="sm" variant="ghost" aria-label={label} className={actionCls} isDisabled startContent={<Unplug size={13} />}>
          <span className={wordCls}>{t("common:actions.disconnect")}</span>
        </Button>
      </ReadOnlyTooltip>
    );
  }

  if (host.kind === "virtual" && iface.bridges.length > 0) {
    return (
      <span className="inline-flex flex-wrap items-center justify-end gap-1">
        {iface.bridges.map((b) => {
          const label = t("detail.actions.detachAria", { name: iface.label, host: b.hostname, iface: b.interface });
          return (
            <ReadOnlyTooltip key={b.bridge_interface_id} show={!canWrite}>
              <span title={label} className="inline-flex">
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={label}
                  className={actionCls}
                  isDisabled={!canWrite}
                  onPress={() => onDetach(iface, b.bridge_interface_id)}
                  startContent={<Unplug size={13} />}
                >
                  <span className="font-mono">{b.hostname}</span>
                </Button>
              </span>
            </ReadOnlyTooltip>
          );
        })}
        {connect}
      </span>
    );
  }
  if (!iface.uplink) return connect;
  return (
    <span className="inline-flex items-center justify-end gap-1">
      {pathButton(true, uplinkKind(iface.uplink))}
      {connect}
    </span>
  );
}
