import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { format, formatDistanceToNow } from "date-fns";
import { ArrowLeft, ArrowRight, Check, Copy, Pencil, Trash2, Waypoints } from "lucide-react";

import type { Cluster, HostOverview, Network, Site, Vip } from "@/api/schemas";
import { ClusterChip } from "@/components/common/ClusterChip";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { UuidChip } from "@/components/common/UuidChip";
import { KindIcon } from "@/components/hosts/parts/HostBits";
import { Button } from "@/components/ui/Button";
import { intToIp, ipToInt } from "@/lib/subnet";
import { cn, copyToClipboard, plural } from "@/lib/utils";

export interface VipDetailPaneProps {
  vip: Vip | undefined;
  notFound: boolean;
  network: Network | undefined;
  site: Site | undefined;
  cluster: Cluster | undefined;
  rows: HostOverview[];
  /** Every VIP, for the other VIPs on the same address map. */
  vips: Vip[];
  vipCount: number;
  canWrite: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onBack: () => void;
}

const eyebrow = "text-[10px] font-medium uppercase tracking-[0.18em] text-default-400";

function When({ label, iso }: { label: string; iso: string }) {
  const d = new Date(iso);
  return (
    <span>
      {label}{" "}
      <span className="text-default-500" title={format(d, "PPpp")}>
        {formatDistanceToNow(d, { addSuffix: true })}
      </span>
    </span>
  );
}

function Tile({ title, children, sub }: { title: string; children: ReactNode; sub: ReactNode }) {
  return (
    <div className="min-w-0 rounded-[18px] border border-foreground/[0.06] bg-content1/60 px-4 py-3.5">
      <p className={eyebrow}>{title}</p>
      <div className="mt-1.5 truncate font-mono text-[17px] font-medium">{children}</div>
      <p className="mt-0.5 truncate text-xs text-default-400">{sub}</p>
    </div>
  );
}

/** The hosts that can hold a VIP: its cluster's members with an address on
 *  the VIP's network. Only facts the overview already carries. */
export function vipHolders(vip: Vip, rows: HostOverview[]): { members: number; holders: { host: HostOverview; ip: string }[] } {
  if (!vip.cluster_id) return { members: 0, holders: [] };
  const members = rows.filter((r) => r.cluster?.id === vip.cluster_id);
  const holders = members.flatMap((host) => {
    const iface = host.interfaces.find((i) => i.network?.id === vip.network_id && i.ip);
    return iface?.ip ? [{ host, ip: iface.ip }] : [];
  });
  holders.sort((a, b) => ipToInt(a.ip) - ipToInt(b.ip));
  return { members: members.length, holders };
}

type Cell = "vip" | "holder" | "other" | "gateway" | "reserved" | "";

/** The 64-address block of the network holding the VIP, the way the
 *  Networks address map colours it. */
function AddressStrip({ vip, network, holders, vips }: { vip: Vip; network: Network; holders: string[]; vips: Vip[] }) {
  const [base, prefix] = network.subnet.split("/");
  const start = ipToInt(base);
  const size = 2 ** (32 - Number(prefix));
  const own = ipToInt(vip.ip);
  const block = Math.min(start + Math.floor((own - start) / 64) * 64, start + Math.max(size - 64, 0));
  const len = Math.min(64, size);
  const holderSet = new Set(holders.map(ipToInt));
  const others = new Set(vips.filter((v) => v.network_id === network.id && v.id !== vip.id).map((v) => ipToInt(v.ip)));
  const gateway = network.gateway ? ipToInt(network.gateway) : null;
  const cell = (n: number): Cell =>
    n === own ? "vip" : holderSet.has(n) ? "holder" : others.has(n) ? "other" : n === gateway ? "gateway" : n === start || n === start + size - 1 ? "reserved" : "";
  const tone: Record<Cell, string> = {
    vip: "bg-vip ring-2 ring-vip/35",
    holder: "bg-success",
    other: "bg-vip/35",
    gateway: "ring-1 ring-inset ring-foreground",
    reserved: "bg-warning",
    "": "bg-foreground/[0.05]",
  };
  return (
    <div className="flex flex-col gap-2.5 rounded-2xl border border-foreground/[0.06] bg-content1/60 p-3.5">
      <div className="grid grid-cols-16 gap-[3px] @xl:grid-cols-32">
        {Array.from({ length: len }, (_, i) => block + i).map((n) => (
          <span key={n} title={intToIp(n)} className={cn("h-3 rounded-[3px]", tone[cell(n)])} />
        ))}
      </div>
      <div className="flex flex-wrap gap-x-3.5 gap-y-1 text-[11px] text-default-400">
        {[
          ["bg-vip", "this VIP"],
          ["bg-success", "hosts that can hold it"],
          ["bg-vip/35", "other VIPs"],
          ["ring-1 ring-inset ring-foreground", "gateway"],
          ["bg-warning", "reserved"],
        ].map(([cls, label]) => (
          <span key={label} className="inline-flex items-center gap-1.5">
            <span aria-hidden className={cn("h-2.5 w-2.5 rounded-[3px]", cls)} />
            {label}
          </span>
        ))}
      </div>
    </div>
  );
}

/** The selected VIP, answer-first: the address, where it lives, who holds it. */
export default function VipDetailPane(p: VipDetailPaneProps) {
  const [copied, setCopied] = useState(false);
  if (!p.vip) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-24 text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-foreground/[0.08] bg-content1 text-vip">
          <Waypoints size={22} aria-hidden />
        </div>
        <p className="mt-2 text-lg font-semibold">{p.notFound ? "VIP not found" : "Select a VIP"}</p>
        <p className="text-sm text-default-400">
          {p.notFound ? "It may have been deleted, or it is outside the current scope." : plural(p.vipCount, "VIP")}
        </p>
      </div>
    );
  }

  const vip = p.vip;
  const { members, holders } = vipHolders(vip, p.rows);
  const copy = async () => {
    if (await copyToClipboard(vip.ip)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }
  };

  return (
    <div className="@container min-h-0 flex-1 overflow-y-auto">
      <header className="flex flex-wrap items-start gap-4 border-b border-foreground/[0.06] px-4 pb-4 pt-5 sm:px-6">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <button type="button" onClick={p.onBack} aria-label="Back to the VIPs" className="text-default-400 hover:text-foreground md:hidden">
              <ArrowLeft size={20} />
            </button>
            <h2 className="font-mono text-[26px] font-medium tracking-tight text-vip sm:text-[30px]">{vip.ip}</h2>
            <Button size="sm" variant="ghost" isIconOnly aria-label="Copy IP" className="text-default-400" onPress={copy}>
              {copied ? <Check size={14} /> : <Copy size={14} />}
            </Button>
          </div>
          <p className="mt-1.5 text-sm text-default-500">
            <span className="font-mono text-foreground">{vip.hostname}</span>
            {vip.description ? <span className="text-default-400"> · {vip.description}</span> : null}
          </p>
        </div>
        <div className="flex gap-2 max-sm:w-full">
          <ReadOnlyTooltip show={!p.canWrite}>
            <Button variant="outline" size="sm" startContent={<Pencil size={13} />} isDisabled={!p.canWrite} onPress={p.onEdit}>
              Edit
            </Button>
          </ReadOnlyTooltip>
          <ReadOnlyTooltip show={!p.canWrite}>
            <Button variant="danger-soft" size="sm" startContent={<Trash2 size={13} />} isDisabled={!p.canWrite} onPress={p.onDelete}>
              Delete
            </Button>
          </ReadOnlyTooltip>
        </div>
      </header>

      <div className="grid grid-cols-2 gap-3 border-b border-foreground/[0.06] px-4 py-4 sm:px-6 @3xl:grid-cols-4">
        <Tile title="Network" sub={p.network ? [p.network.description, p.network.vlan != null ? `VLAN ${p.network.vlan}` : null].filter(Boolean).join(" · ") || "—" : "—"}>
          {p.network ? (
            <Link to={`/networks/${p.network.id}`} className="text-primary-300 hover:underline">
              {p.network.subnet}
            </Link>
          ) : (
            "—"
          )}
        </Tile>
        <Tile title="Site" sub="from its network">
          {p.site ? (
            <Link to={`/sites/${p.site.id}`} className="font-sans hover:underline">
              {p.site.name}
            </Link>
          ) : (
            "—"
          )}
        </Tile>
        <Tile title="Cluster" sub={p.cluster ? plural(holders.length, "host") + " can hold it" : "not tied to one"}>
          {p.cluster ? (
            <Link to={`/clusters/${p.cluster.id}`} className="hover:underline">
              {p.cluster.name}
            </Link>
          ) : (
            "—"
          )}
        </Tile>
        <Tile title="MAC" sub={vip.mac ? "recorded" : "none recorded"}>
          {vip.mac ?? "—"}
        </Tile>
      </div>

      <section className="border-b border-foreground/[0.06] px-4 py-5 sm:px-6">
        <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
          <h3 className={eyebrow}>Held by</h3>
          {p.cluster && p.network && (
            <span className="ml-auto text-xs text-default-400">
              members of {p.cluster.name} with an address on {p.network.subnet}
            </span>
          )}
        </div>
        <div className="overflow-hidden rounded-2xl border border-foreground/[0.06]">
          {!p.cluster ? (
            <p className="px-3.5 py-3 text-[13px] text-default-400">
              Not tied to a cluster: nothing here says which hosts carry it. Pick its cluster to list them.
            </p>
          ) : holders.length === 0 ? (
            <p className="px-3.5 py-3 text-[13px] text-default-400">
              No member of <ClusterChip cluster={p.cluster} /> has an address on this network.
            </p>
          ) : (
            holders.map(({ host, ip }) => (
              <div key={host.id} className="flex items-center gap-3 border-t border-foreground/[0.06] px-3.5 py-2.5 text-[13px] first:border-t-0">
                <KindIcon kind={host.kind} size={14} />
                <Link to={`/hosts/${host.id}`} className="font-mono hover:text-primary-300">
                  {host.hostname}
                </Link>
                <span className="text-xs text-default-400">{host.kind}</span>
                <span className="ml-auto font-mono text-xs text-default-500">{ip}</span>
              </div>
            ))
          )}
        </div>
        {p.cluster && members > holders.length && (
          <p className="mt-2 text-xs text-default-400">
            {plural(members - holders.length, "other member")} of {p.cluster.name} {members - holders.length === 1 ? "has" : "have"} no address on this network.
          </p>
        )}
      </section>

      {p.network && (
        <section className="border-b border-foreground/[0.06] px-4 py-5 sm:px-6">
          <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
            <h3 className={eyebrow}>On the address map</h3>
            <Link to={`/networks/${p.network.id}`} className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-primary-300 hover:underline">
              Open in Networks <ArrowRight size={12} aria-hidden />
            </Link>
          </div>
          <AddressStrip vip={vip} network={p.network} holders={holders.map((h) => h.ip)} vips={p.vips} />
        </section>
      )}

      <footer className="flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-4 text-[11.5px] text-default-400 sm:px-6">
        <UuidChip value={vip.id} truncate={false} />
        <When label="Created" iso={vip.created_at} />
        <When label="Updated" iso={vip.updated_at} />
      </footer>
    </div>
  );
}
