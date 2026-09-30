import { Plug, Unplug } from "lucide-react";

import type { HostKind, HostOverviewInterface } from "@/api/schemas";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Button } from "@/components/ui/Button";

export interface InterfaceActionsProps {
  iface: HostOverviewInterface;
  hostKind: HostKind;
  canWrite: boolean;
  onConnect: (iface: HostOverviewInterface) => void;
  onDisconnect: (iface: HostOverviewInterface) => void;
  onDetach: (iface: HostOverviewInterface, bridgeInterfaceId: string) => void;
  /** Interface id whose host cable is being removed. */
  disconnectingId?: string;
  /** VM interface + bridge being detached. */
  detaching?: { vmInterfaceId: string; bridgeInterfaceId: string };
}

const actionCls = "text-default-400 hover:text-danger";

/**
 * The detail page's wiring actions for one interface, unchanged from before
 * the restructure: a VM interface detaches from each of its bridges and can
 * connect to another; a physical interface with a host-to-host cable can be
 * disconnected; an uncabled one can be connected. An appliance cable is
 * read-only here (the appliance editor owns it).
 *
 * Stateless on purpose: `HostInterfacesTable` renders it in both its table
 * and its card layout, so it must not hold state of its own.
 */
export function InterfaceActions({
  iface,
  hostKind,
  canWrite,
  onConnect,
  onDisconnect,
  onDetach,
  disconnectingId,
  detaching,
}: InterfaceActionsProps) {
  const connect = (
    <ReadOnlyTooltip show={!canWrite}>
      <Button
        size="sm"
        variant="outline"
        isDisabled={!canWrite}
        startContent={<Plug size={12} />}
        onPress={() => onConnect(iface)}
        aria-label={`Connect ${iface.name}`}
      >
        Connect
      </Button>
    </ReadOnlyTooltip>
  );

  if (hostKind === "virtual") {
    return (
      <span className="inline-flex flex-wrap items-center justify-end gap-1">
        {iface.bridges.map((b) => {
          const label = `Detach ${iface.name} from ${b.hostname} · ${b.interface}`;
          return (
            <ReadOnlyTooltip key={b.bridge_interface_id} show={!canWrite}>
              <span title={label} className="inline-flex">
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={label}
                  className={actionCls}
                  isDisabled={!canWrite}
                  isLoading={
                    detaching?.vmInterfaceId === iface.id &&
                    detaching.bridgeInterfaceId === b.bridge_interface_id
                  }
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

  const c = iface.cabled_to;
  if (c?.kind === "host") {
    const label = `Disconnect ${iface.name} from ${c.hostname ?? "host"} · ${c.interface ?? "interface"}`;
    return (
      <ReadOnlyTooltip show={!canWrite}>
        <span title={label} className="inline-flex">
          <Button
            size="sm"
            variant="ghost"
            aria-label={label}
            className={actionCls}
            isDisabled={!canWrite}
            isLoading={disconnectingId === iface.id}
            onPress={() => onDisconnect(iface)}
            startContent={<Unplug size={13} />}
          >
            Disconnect
          </Button>
        </span>
      </ReadOnlyTooltip>
    );
  }
  if (c?.kind === "appliance") return null;
  return connect;
}
