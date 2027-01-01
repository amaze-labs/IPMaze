/**
 * What the last scan of a network found (#595), read off `GET /api/scans`: who
 * a finding is about, the button it offers and how it is ignored. The rules
 * that need the records (`fix`, what is left out) are the server's.
 */
import {
  HostCreateSchema,
  type Addressing,
  type Scan,
  type ScanFinding,
  type ScanFindingKind,
  type ScanIgnoreCreate,
  type ScanParty,
} from "@/api/schemas";
import i18n from "@/i18n";
import { hides } from "@/lib/hidden";
import { recordPath } from "@/lib/pageLinks";

/** The network's scan, when it has one. */
export const scanOf = (scans: Scan[] | undefined, networkId: string | undefined): Scan | undefined =>
  scans?.find((s) => s.network_id === networkId);

/** About the scan as a whole: said above the list, never a row of it. */
const NOTICES: ScanFindingKind[] = ["one_mac_many_addresses", "every_address_answered", "nothing_answered"];
export const isNotice = (f: ScanFinding) => NOTICES.includes(f.kind);

/** An address nobody has, of a device nobody recorded. */
export const isUnrecorded = (f: ScanFinding) => f.kind === "not_recorded" || f.kind === "not_recorded_local_mac";

/** An unknown device in the DHCP pool: the ones the network's switch leaves out. */
export const isPoolUnknown = (f: ScanFinding) => isUnrecorded(f) && f.pool === "inside";

/** The server's word, of a device nobody recorded. */
const isVirtual = (f: ScanFinding) => f.hint === "virtual_machine";

/** A MAC that software made up (its "locally administered" bit), most often a
 *  phone's: the next one may be another. A virtual machine's stays, and so
 *  does the one of a recorded device. */
export const hasRandomMac = (f: ScanFinding) =>
  devicesOf(f).length === 0 && !isHiddenDevice(f) && !isVirtual(f) && f.macs.some(({ mac }) => (parseInt(mac.slice(0, 2), 16) & 2) !== 0);

/** What the MAC of a device nobody recorded says about it; null = nothing. */
export function makerOf(f: ScanFinding): string | null {
  if (isVirtual(f)) return i18n.t("scan:seen.virtualMachine");
  return f.macs.find((m) => m.vendor)?.vendor ?? (hasRandomMac(f) ? i18n.t("scan:seen.randomMac") : null);
}

/** The page of a host or an appliance; the others have none. */
export const partyPath = (p: ScanParty): string | null =>
  (p.kind === "host" || p.kind === "appliance") && p.id ? recordPath({ kind: p.kind, id: p.id }) : null;

/** The recorded devices a finding is about: who has the address, else who
 *  answered at it. Empty for a device nobody recorded. */
export const devicesOf = (f: ScanFinding): ScanParty[] =>
  hides(f, "owner") ? [] : f.owner && partyPath(f.owner) ? [f.owner] : f.devices;

/** It is about a recorded device too that this access doesn't see (#742):
 *  never a device nobody recorded. */
export const isHiddenDevice = (f: ScanFinding) =>
  hides(f, "owner") || (hides(f, "devices") && !(f.owner && partyPath(f.owner)));

export type ScanOffer = "register" | "add-mac" | "change" | "update-address" | "open";

/** What the button of a finding does; null = no button. */
export function offers(f: ScanFinding): ScanOffer | null {
  if (isNotice(f)) return null;
  // A reserved address whose device is recorded isn't registered twice.
  if (isUnrecorded(f) || (f.kind === "reserved_in_use" && f.devices.length === 0 && !isHiddenDevice(f))) return "register";
  if (f.fix && f.kind === "mac_missing") return "add-mac";
  if (f.fix && f.kind === "address_changed") return f.pool === "inside" ? "update-address" : "change";
  return devicesOf(f).length > 0 ? "open" : null;
}

/** What a form is filled in with when a device is registered from a find. */
export interface FoundDevice {
  hostname: string;
  site_id: string;
  network_id: string;
  /** The address to record; null = a lease of the DHCP pool. */
  ip: string | null;
  mac: string | null;
  addressing: Addressing;
  /** Where it answered. */
  seenAt: string;
  inPool: boolean;
  maker: string | null;
  virtual: boolean;
}

export function prefillOf(f: ScanFinding, scan: Scan): FoundDevice {
  const inPool = f.pool === "inside";
  // In the pool only a person knows whether the server always gives it that
  // address. One kept there by a reservation of ours is taken: as a lease the
  // reservation would never be used up, and the find would stay.
  const addressing = !inPool ? "static" : f.kind === "reserved_in_use" ? "reserved" : "dhcp";
  const name = HostCreateSchema.shape.hostname.safeParse(f.name?.split(".")[0]);
  const seenAt = f.ip ?? "";
  return {
    hostname: name.success ? name.data : "",
    site_id: scan.site_id,
    network_id: scan.network_id,
    ip: addressing === "dhcp" ? null : seenAt,
    mac: f.macs[0]?.mac ?? null,
    addressing,
    seenAt,
    inPool,
    maker: makerOf(f),
    virtual: isVirtual(f),
  };
}

/** Somebody on an address that belongs to somebody else is always listed. */
export const canIgnore = (f: ScanFinding) => !isNotice(f) && f.kind !== "ip_conflict" && f.kind !== "different_device";

/** What has to be ignored for the finding to go: every MAC that answered and
 *  isn't ignored yet, or the address where the scan sees no MAC. */
export function toIgnore(f: ScanFinding, scan: Scan): ScanIgnoreCreate[] {
  if (f.macs.length === 0) return f.ip ? [{ ip: f.ip }] : [];
  return f.macs.filter(({ mac }) => !scan.ignored.some((i) => i.mac === mac)).map(({ mac }) => ({ mac }));
}

/** An address beside another of the same /24: `.199`. */
export const shortIp = (ip: string, beside: string | null) => {
  const net = ip.slice(0, ip.lastIndexOf(".") + 1);
  return beside?.startsWith(net) ? ip.slice(net.length - 1) : ip;
};
