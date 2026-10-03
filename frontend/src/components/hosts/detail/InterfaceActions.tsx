import { Plug, Unplug } from "lucide-react";

import type { HostKind, HostOverviewInterface } from "@/api/schemas";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Button } from "@/components/ui/Button";
import { wifiConnection } from "@/lib/interfaces";
import { cabledPortName } from "@/lib/ports";

export interface InterfaceActionsProps {
  iface: HostOverviewInterface;
  hostKind: HostKind;
  canWrite: boolean;
  onConnect: (iface: HostOverviewInterface) => void;
  /** Its cable (to an appliance port or another host) or its Wi-Fi is to be removed. */
  onDisconnect: (iface: HostOverviewInterface) => void;
  /** One of a VM interface's bridges is to be detached. */
  onDetach: (iface: HostOverviewInterface, bridgeInterfaceId: string) => void;
}

const actionCls = "text-default-400 hover:text-danger";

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
export function InterfaceActions({ iface, hostKind, canWrite, onConnect, onDisconnect, onDetach }: InterfaceActionsProps) {
  if (iface.represents_bond_id) return null;

  const connect = (
    <ReadOnlyTooltip show={!canWrite}>
      <Button
        size="sm"
        variant="outline"
        isDisabled={!canWrite}
        startContent={<Plug size={12} />}
        onPress={() => onConnect(iface)}
        aria-label={`Connect ${iface.label}`}
      >
        Connect
      </Button>
    </ReadOnlyTooltip>
  );

  const c = iface.cabled_to;
  if (c || iface.wifi) {
    const peer = !c
      ? `Wi-Fi ${wifiConnection(iface.wifi!)}`
      : c.kind === "host"
        ? `${c.hostname ?? "host"} · ${c.interface ?? "interface"}`
        : `${c.appliance_name ?? "appliance"}${c.port_number !== null ? ` · ${cabledPortName(c, { lower: true })}` : ""}`;
    const label = `Disconnect ${iface.label} from ${peer}`;
    return (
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
            Disconnect
          </Button>
        </span>
      </ReadOnlyTooltip>
    );
  }

  if (hostKind === "virtual" && iface.bridges.length > 0) {
    return (
      <span className="inline-flex flex-wrap items-center justify-end gap-1">
        {iface.bridges.map((b) => {
          const label = `Detach ${iface.label} from ${b.hostname} · ${b.interface}`;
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
  return connect;
}
