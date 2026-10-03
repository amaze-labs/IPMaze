import type { ReactNode } from "react";

import type { CabledTo, HostOverview, HostOverviewInterface } from "@/api/schemas";
import { section } from "@/components/common/Section";
import { guestsOf, type HostsById } from "@/components/hosts/parts/HostBits";
import { currentNodeId } from "@/lib/hostTree";
import { plural } from "@/lib/utils";
import { wifiConnection } from "@/lib/interfaces";
import { cabledPortName } from "@/lib/ports";

/** One figure of the box: a big mono number and what it counts, as on the
 *  appliance page. */
function Count({ n, label }: { n: ReactNode; label: string }) {
  return (
    <div>
      <b className="mr-1.5 font-mono text-[28px] font-semibold tabular-nums">{n}</b>
      <span className="text-[13px] text-default-400">{label}</span>
    </div>
  );
}

const name = (s: ReactNode) => <span className="font-mono text-foreground">{s}</span>;

const MODE: Record<string, string> = { lacp: "LACP", static: "static", "active-backup": "active-backup" };

/** `sw-core port 1`, `sw-core uplink-a` (a named port, #196), `nas-01 · eth1`. */
function cableText(c: CabledTo): string {
  if (c.kind === "host") return `${c.hostname ?? "a host"}${c.interface ? ` · ${c.interface}` : ""}`;
  return `${c.appliance_name ?? "an appliance"}${c.port_number !== null ? ` ${cabledPortName(c, { lower: true })}` : ""}`;
}

/** A LAG's ports on one switch, in bond order: `port 5+6`, or the names
 *  when any is named (`uplink-a + uplink-b`). */
function lagPorts(cables: CabledTo[]): string {
  if (cables.every((c) => !c.port_label)) return `port ${cables.map((c) => c.port_number).join("+")}`;
  return cables.map((c) => cabledPortName(c, { lower: true })).join(" + ");
}

/** How the address reaches the wire: `via bond0 (LACP to sw-core port 5+6)`,
 *  `via eth0 to sw-core port 1`, `via eth0, bridged on pve-01 · vmbr0`,
 *  `via vmbr0 on eth0 to …`. Only what is recorded; nothing guessed. */
function via(iface: HostOverviewInterface, row: HostOverview, byId: Map<string, HostOverviewInterface>): ReactNode {
  if (iface.represents_bond_id) {
    const bond = row.bonds.find((b) => b.id === iface.represents_bond_id);
    const cables = (bond?.member_ids ?? []).map((id) => byId.get(id)?.cabled_to ?? null);
    const first = cables[0];
    // One appliance on every member: the LAG's far end, ports in bond order.
    const oneSwitch =
      first?.kind === "appliance" &&
      cables.every((c) => c?.kind === "appliance" && c.appliance_id === first.appliance_id);
    const mode = bond ? MODE[bond.mode] ?? bond.mode : "bond";
    return (
      <>
        {" "}
        via {name(iface.label)} ({mode}
        {oneSwitch && (
          <>
            {" "}
            to {name(first.appliance_name ?? "an appliance")} {lagPorts(cables as CabledTo[])}
          </>
        )}
        )
      </>
    );
  }
  if (iface.cabled_to) {
    return (
      <>
        {" "}
        via {name(iface.label)} to {name(cableText(iface.cabled_to))}
      </>
    );
  }
  if (iface.wifi) {
    return (
      <>
        {" "}
        via {name(iface.label)} on Wi-Fi {name(wifiConnection(iface.wifi))}
      </>
    );
  }
  if (iface.bridges.length > 0) {
    const b = iface.bridges[0];
    return (
      <>
        {" "}
        via {name(iface.label)}, bridged on{" "}
        {iface.bridges.length === 1 ? name(`${b.hostname} · ${b.interface}`) : plural(iface.bridges.length, "node")}
      </>
    );
  }
  const target = iface.bridged_to_interface_id ? byId.get(iface.bridged_to_interface_id) : undefined;
  if (target) {
    return (
      <>
        {" "}
        via {name(iface.label)} on {name(target.label)}
        {target.cabled_to && <> to {name(cableText(target.cabled_to))}</>}
      </>
    );
  }
  return <> via {name(iface.label)}</>;
}

/** Where a VM runs, said once on the page (#133: the current node only when
 *  it is known, never a guess). */
function placement(row: HostOverview, hostsById: HostsById): ReactNode {
  const n = row.parent_host_ids.length;
  if (n === 0) return "no node recorded";
  const of = row.derived_cluster ? <> of {name(row.derived_cluster.name)}</> : null;
  const currentId = currentNodeId(row);
  if (currentId === null) {
    return (
      <>
        runs on <span className="font-mono text-warning">any of {n}</span> nodes{of}, current node unknown
      </>
    );
  }
  return (
    <>
      runs on {name(hostsById.get(currentId)?.hostname ?? "an unknown node")}
      {n > 1 && (
        <>
          {" "}
          (HA, eligible on {n} nodes{of})
        </>
      )}
    </>
  );
}

/**
 * The answer box (§3.6 item 2), shaped like the appliance page's: the host's
 * address big, how many interfaces are cabled (or, for a VM, bridged), how
 * many VMs a node runs, then one sentence that says it all — address,
 * network, how it is wired, where it runs.
 * `peersKnown`: `hostsById` holds the full overview list; until then what
 * needs other hosts (guests, node names) is left out, never "no VMs".
 */
export function HostAnswer({
  row,
  hostsById,
  peersKnown,
}: {
  row: HostOverview;
  hostsById: HostsById;
  peersKnown: boolean;
}) {
  const isVm = row.kind === "virtual";
  const byId = new Map(row.interfaces.map((i) => [i.id, i]));
  // The address the host is known by: its first IP (the overview lists them
  // IP-sorted), or a DHCP lease when that is all it has.
  const primary = row.interfaces.find((i) => i.ip) ?? row.interfaces.find((i) => i.addressing === "dhcp");
  const moreIps = row.interfaces.filter((i) => i.ip && i.id !== primary?.id).length;
  const wired = isVm
    ? row.interfaces.filter((i) => i.bridges.length > 0).length
    : row.interfaces.filter((i) => i.cabled_to).length;
  // On the air (#204): counted apart, and only when there is any.
  const wireless = isVm ? 0 : row.interfaces.filter((i) => i.wifi).length;
  const guests = !isVm && row.guest_ids.length > 0 && peersKnown ? guestsOf(row, hostsById) : null;

  const parts: ReactNode[] = [];
  if (primary) {
    parts.push(
      <>
        {primary.ip ? <span className="font-mono text-foreground">{primary.ip}</span> : "A DHCP lease"}
        {primary.network && (
          <>
            {" "}
            on <span className="font-mono">{primary.network.subnet}</span>
          </>
        )}
        {via(primary, row, byId)}
        {moreIps > 0 && <>, plus {plural(moreIps, "more address", "more addresses")}</>}
      </>
    );
  } else {
    parts.push(row.interfaces.length === 0 ? "No interfaces recorded" : `${plural(row.interfaces.length, "interface")}, no address`);
  }
  if (isVm && (row.parent_host_ids.length === 0 || peersKnown)) parts.push(placement(row, hostsById));
  if (guests) {
    parts.push(
      <>
        runs {plural(guests.current.length, "VM")}
        {guests.eligible.length > 0 && <> ({guests.eligible.length} more can fail over here)</>}
      </>
    );
  }

  return (
    <div className={`${section} mb-[18px] flex min-w-0 flex-wrap items-baseline gap-x-7 gap-y-3 px-[22px] py-[18px]`}>
      <div className="min-w-0">
        <b className="mr-1.5 break-all font-mono text-2xl font-semibold tabular-nums">
          {primary?.ip ?? (primary ? "DHCP" : "—")}
        </b>
        <span className="text-[13px] text-default-400">{primary?.network?.subnet ?? (primary ? "" : "no address")}</span>
      </div>
      {(wired > 0 || wireless === 0) && <Count n={wired} label={isVm ? "bridged" : "cabled"} />}
      {wireless > 0 && <Count n={wireless} label="on Wi-Fi" />}
      {!isVm && row.guest_ids.length > 0 && (
        <Count n={guests ? guests.current.length : "—"} label={guests?.current.length === 1 ? "VM" : "VMs"} />
      )}
      <p className="basis-full text-[13.5px] text-default-600">
        {parts.map((p, i) => (
          <span key={i}>
            {i > 0 && ", "}
            {p}
          </span>
        ))}
        .{row.interfaces.length > 0 && row.site_id === null && " Its networks don't put it on a single site."}
      </p>
    </div>
  );
}
