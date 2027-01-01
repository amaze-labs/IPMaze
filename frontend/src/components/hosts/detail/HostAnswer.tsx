import { endHidden } from "@/lib/hostConnections";
import { hides } from "@/lib/hidden";
import type { ReactElement, ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";

import { SubnetPlace } from "@/components/common/SubnetPlace";
import type { CabledTo, HostOverview, HostOverviewInterface } from "@/api/schemas";
import { PublicOf } from "@/components/common/PublicAddressesField";
import { section } from "@/components/common/Section";
import { guestsOf, type HostsById } from "@/components/hosts/parts/HostBits";
import i18n, { locale } from "@/i18n";
import { currentNodeId, nodesHidden } from "@/lib/hostTree";
import { wifiConnection } from "@/lib/interfaces";
import { pathHidden } from "@/lib/pathSteps";
import { poeName, shortFrom } from "@/lib/poe";
import { cabledPortName, cabledPrintedName } from "@/lib/ports";
import { extraPublicAddresses, publicAddressesText } from "@/lib/publicAddresses";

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

type SayKey =
  | "addr"
  | "addrOn"
  | "lease"
  | "leaseOn"
  | "via"
  | "viaBond"
  | "viaBondTo"
  | "viaCable"
  | "viaWifi"
  | "viaBridge"
  | "viaBridges"
  | "viaOn"
  | "viaOnTo"
  | "runsOn"
  | "runsOnHa"
  | "runsOnHaCluster"
  | "runsOnAnyOf"
  | "runsOnAnyOfCluster";

const mono = { mono: <span className="font-mono text-foreground" /> };

/** One clause of the sentence, its identifiers mono. */
function Say({
  k,
  values,
  count,
  components = mono,
}: {
  k: SayKey;
  values: Record<string, unknown>;
  count?: number;
  components?: Record<string, ReactElement>;
}) {
  return <Trans ns="hosts" i18nKey={`answer.${k}`} values={values} count={count} components={components} />;
}

const bondMode = (m: string): string =>
  m === "lacp" ? "LACP" : m === "static" ? i18n.t("hosts:answer.modeStatic") : m;

/** `sw-core port 1`, `sw-core uplink-a` (a named port, #196), `nas-01 · eth1`. */
function cableText(c: CabledTo): string {
  if (c.kind === "host") return `${c.hostname ?? i18n.t("hosts:answer.aHost")}${c.interface ? ` · ${c.interface}` : ""}`;
  return `${c.appliance_name ?? i18n.t("hosts:answer.anAppliance")}${c.port_number !== null ? ` ${cabledPortName(c, { lower: true })}` : ""}`;
}

/** A LAG's ports on one switch, in bond order: `port 5+6` (the printed
 *  numbers, #519; `1/1/5+1/1/6` with a prefix, #636), or the names when any is named or unnumbered
 *  (`uplink-a + uplink-b`, `SFP+ 1 + SFP+ 2`). */
function lagPorts(cables: CabledTo[]): string {
  const printed = cables.map(cabledPrintedName);
  if (cables.every((c, i) => !c.port_label && printed[i] !== null)) {
    const ports = printed.join("+");
    return cables.some((c) => c.port_number_prefix) ? ports : i18n.t("hosts:answer.lagPorts", { ports });
  }
  return cables.map((c) => cabledPortName(c, { lower: true })).join(" + ");
}

/** How the address reaches the wire: `via bond0 (LACP to sw-core port 5+6)`,
 *  `via eth0 to sw-core port 1`, `via eth0, bridged on pve-01 · vmbr0`,
 *  `via vmbr0 on eth0 to …`. Only what is recorded; nothing guessed. */
function via(iface: HostOverviewInterface, row: HostOverview, byId: Map<string, HostOverviewInterface>): ReactNode {
  const name = iface.label;
  if (iface.represents_bond_id) {
    const bond = row.bonds.find((b) => b.id === iface.represents_bond_id);
    const cables = (bond?.member_ids ?? []).map((id) => byId.get(id)?.cabled_to ?? null);
    const first = cables[0];
    // One appliance on every member: the LAG's far end, ports in bond order.
    const oneSwitch =
      first?.kind === "appliance" &&
      cables.every((c) => c?.kind === "appliance" && c.appliance_id === first.appliance_id);
    const mode = bond ? bondMode(bond.mode) : i18n.t("hosts:ifaceCells.bond");
    return (
      <>
        {" "}
        {oneSwitch ? (
          <Say
            k="viaBondTo"
            values={{
              name,
              mode,
              appliance: first.appliance_name ?? i18n.t("hosts:answer.anAppliance"),
              ports: lagPorts(cables as CabledTo[]),
            }}
          />
        ) : (
          <Say k="viaBond" values={{ name, mode }} />
        )}
      </>
    );
  }
  if (iface.cabled_to) {
    return (
      <>
        {" "}
        <Say k="viaCable" values={{ name, peer: cableText(iface.cabled_to) }} />
      </>
    );
  }
  if (iface.wifi) {
    return (
      <>
        {" "}
        <Say k="viaWifi" values={{ name, conn: wifiConnection(iface.wifi) }} />
      </>
    );
  }
  if (iface.bridges.length > 0) {
    const b = iface.bridges[0];
    return (
      <>
        {" "}
        {iface.bridges.length === 1 ? (
          <Say k="viaBridge" values={{ name, bridge: `${b.hostname} · ${b.interface}` }} />
        ) : (
          <Say k="viaBridges" values={{ name }} count={iface.bridges.length} />
        )}
      </>
    );
  }
  const target = iface.bridged_to_interface_id ? byId.get(iface.bridged_to_interface_id) : undefined;
  if (target) {
    return (
      <>
        {" "}
        {target.cabled_to ? (
          <Say k="viaOnTo" values={{ name, target: target.label, peer: cableText(target.cabled_to) }} />
        ) : (
          <Say k="viaOn" values={{ name, target: target.label }} />
        )}
      </>
    );
  }
  return (
    <>
      {" "}
      <Say k="via" values={{ name }} />
    </>
  );
}

/** Where a VM runs, said once on the page (#133: the current node only when
 *  it is known, never a guess). */
function placement(row: HostOverview, hostsById: HostsById): ReactNode {
  const n = row.parent_host_ids.length;
  if (nodesHidden(row) && currentNodeId(row) === null) return <Say k="runsOn" values={{ node: i18n.t("common:cantSee") }} />;
  if (n === 0) return i18n.t("hosts:answer.noNode");
  const cluster = row.derived_cluster?.name;
  const currentId = currentNodeId(row);
  if (currentId === null) {
    return (
      <Say
        k={cluster ? "runsOnAnyOfCluster" : "runsOnAnyOf"}
        values={{ n, cluster }}
        components={{ ...mono, warn: <span className="font-mono text-warning" /> }}
      />
    );
  }
  const node = hostsById.get(currentId)?.hostname ?? i18n.t("hosts:answer.unknownNode");
  if (n === 1) return <Say k="runsOn" values={{ node }} />;
  return <Say k={cluster ? "runsOnHaCluster" : "runsOnHa"} values={{ node, n, cluster }} />;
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
  const { t } = useTranslation(["hosts", "common"]);
  const isVm = row.kind === "virtual";
  const byId = new Map(row.interfaces.map((i) => [i.id, i]));
  // The address the host is known by: its first IP (the overview lists them
  // IP-sorted), or a DHCP lease when that is all it has.
  const primary = row.interfaces.find((i) => i.ip) ?? row.interfaces.find((i) => i.addressing === "dhcp");
  // Its public addresses (#610), the leading interface's first; a machine may
  // have nothing else.
  const publics = [primary, ...row.interfaces.filter((i) => i !== primary)].flatMap((i) =>
    i ? extraPublicAddresses(i.ip, i.public_addresses) : []
  );
  const onlyPublic = !primary && publics.length > 0;
  // It has one, on a network this access doesn't see (#742).
  const hiddenAddress = !primary && !onlyPublic && row.interfaces.some((i) => hides(i, "ip"));
  const moreIps = row.interfaces.filter((i) => i.ip && i.id !== primary?.id).length;
  const wired = isVm
    ? row.interfaces.filter((i) => i.bridges.length > 0 || endHidden(i)).length
    : row.interfaces.filter((i) => i.cabled_to || endHidden(i)).length;
  // On the air (#204): counted apart, and only when there is any.
  const wireless = isVm ? 0 : row.interfaces.filter((i) => i.wifi).length;
  const guests = !isVm && row.guest_ids.length > 0 && peersKnown ? guestsOf(row, hostsById) : null;

  // Over PoE (#583): who powers it, or why nobody does. One sentence each.
  const takes = row.interfaces.filter((i) => i.poe_needed);
  const poweredBy = [...new Set(takes.filter((i) => i.poe_in === "powered" && !i.poe_injector).map((i) => i.cabled_to?.appliance_name ?? ""))].filter(Boolean);
  const byInjector = takes.flatMap((i) => (i.poe_in === "powered" && i.poe_injector ? [i.poe_injector] : []));
  // Cabled and with no state: its path goes where this access can't see.
  const unpowered = poweredBy.length === 0 && byInjector.length === 0 && !takes.some((i) => pathHidden(i.path) && !i.poe_in) && takes.length > 0 && !takes.some((i) => i.poe_in === "short");

  const parts: ReactNode[] = [];
  if (primary) {
    parts.push(
      <>
        <Say
          k={primary.ip ? (primary.network ? "addrOn" : "addr") : primary.network ? "leaseOn" : "lease"}
          values={{ ip: primary.ip, subnet: primary.network?.subnet }}
          components={{ ...mono, sub: <span className="font-mono" /> }}
        />
        {via(primary, row, byId)}
        {moreIps > 0 && t("answer.plusMore", { count: moreIps })}
      </>
    );
  } else if (onlyPublic) {
    parts.push(t("answer.publicOnly", { address: publicAddressesText(publics) }));
  } else if (!hiddenAddress) {
    parts.push(row.interfaces.length === 0 ? t("answer.noInterfaces") : t("answer.interfacesNoAddress", { count: row.interfaces.length }));
  }
  if (isVm && (row.parent_host_ids.length === 0 || peersKnown)) parts.push(placement(row, hostsById));
  if (guests) {
    parts.push(
      guests.eligible.length > 0
        ? t("answer.runsVmsHa", { count: guests.current.length, more: guests.eligible.length })
        : t("answer.runsVms", { count: guests.current.length })
    );
  }

  return (
    <div className={`${section} mb-[18px] flex min-w-0 flex-wrap items-baseline gap-x-7 gap-y-3 px-[22px] py-[18px]`}>
      <div className="min-w-0">
        <b className="mr-1.5 break-all font-mono text-2xl font-semibold tabular-nums">
          {primary?.ip ?? (primary ? "DHCP" : (publicAddressesText(publics) ?? "—"))}
        </b>
        <span className="text-[13px] text-default-400">
          {primary?.network?.subnet ?? (primary ? "" : onlyPublic ? t("common:publicWord") : hiddenAddress ? t("common:cantSee") : t("answer.noAddress"))}
          {primary?.network && <SubnetPlace id={primary.network.id} />}
        </span>
        {!onlyPublic && <PublicOf ip={primary?.ip} addresses={publics} copy className="ml-2 text-[15px]" />}
      </div>
      {(wired > 0 || wireless === 0) && <Count n={wired} label={isVm ? t("answer.bridged") : t("answer.cabled")} />}
      {wireless > 0 && <Count n={wireless} label={t("answer.onWifi")} />}
      {!isVm && row.guest_ids.length > 0 && (
        <Count n={guests ? guests.current.length : "—"} label={t("answer.countVms", { count: guests?.current.length ?? 0 })} />
      )}
      <p className="basis-full text-[13.5px] text-default-600">
        {parts.map((p, i) => (
          <span key={i}>
            {i > 0 && ", "}
            {p}
          </span>
        ))}
        {parts.length > 0 && "."}
        {poweredBy.length > 0 && (
          <>
            {" "}
            <Trans
              t={t}
              i18nKey="common:poe.poweredBy"
              values={{ name: new Intl.ListFormat(locale(), { type: "conjunction" }).format(poweredBy) }}
              components={{ b: <b className="font-semibold text-foreground" /> }}
            />
          </>
        )}
        {byInjector.map((i) => (
          <span key={i.id}>
            {" "}
            <Trans
              t={t}
              i18nKey="common:poe.injectorBy"
              values={{ name: i.name, standard: poeName(i.poe_standard ?? "unknown") }}
              components={{ b: <b className="font-semibold text-foreground" /> }}
            />
          </span>
        ))}
        {takes
          .filter((i) => i.poe_in === "short")
          .map((i) => (
            <span key={i.id} className="text-danger">
              {" "}
              {shortFrom(i.poe_needed!, i.poe_injector, i.cabled_to?.port_poe_standard)}
            </span>
          ))}
        {unpowered &&
          ` ${takes.some((i) => i.poe_in === "none") ? t("common:poe.noneThere") : t("common:poe.uncabled", { need: poeName(takes[0].poe_needed!) })}`}
        {row.interfaces.length > 0 && row.site_id === null && ` ${t("answer.noSingleSite")}`}
      </p>
    </div>
  );
}
