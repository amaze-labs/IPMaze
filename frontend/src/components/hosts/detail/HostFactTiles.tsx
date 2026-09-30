import type { ReactNode } from "react";
import { format, formatDistanceToNow } from "date-fns";

import type { HostOverview } from "@/api/schemas";
import { guestsOf, type HostsById } from "@/components/hosts/parts/HostBits";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const none = (text: string) => <span className="text-default-400 font-normal">{text}</span>;

function Tile({
  label,
  value,
  sub,
  mono = false,
  title,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  mono?: boolean;
  title?: string;
}) {
  return (
    <div className="rounded-2xl border border-foreground/[0.06] bg-content1/60 px-4 py-3 min-w-0">
      <div className="text-[10px] uppercase tracking-[0.18em] text-default-400">{label}</div>
      <div
        className={"mt-1 text-[15px] leading-snug break-words " + (mono ? "font-mono font-medium" : "font-semibold")}
        title={title}
      >
        {value}
      </div>
      {sub != null && sub !== "" && (
        <div className="mt-0.5 text-xs text-default-400 truncate">{sub}</div>
      )}
    </div>
  );
}

/** The VM's placement tile: its current node, "any of N" (HA, current node
 *  unknown — never guessed, #133), its only node, or unplaced. */
function placementTile(row: HostOverview, hostsById: HostsById) {
  const n = row.parent_host_ids.length;
  const name = (id: string) => hostsById.get(id)?.hostname ?? "unknown node";
  if (n === 0) return <Tile label="Placement" value={none("unplaced")} sub="no node recorded" />;
  if (row.parent_host_id) {
    return (
      <Tile
        label="Runs on"
        mono
        value={name(row.parent_host_id)}
        sub={n > 1 ? `HA · eligible on ${n} nodes` : "single node"}
      />
    );
  }
  if (n === 1) return <Tile label="Runs on" mono value={name(row.parent_host_ids[0])} sub="single node" />;
  return (
    <Tile
      label="Placement"
      mono
      value={<span className="text-warning">any of {n}</span>}
      sub="current node unknown"
      title={row.parent_host_ids.map(name).join(", ")}
    />
  );
}

/** §3.6 item 2: Kind, Cluster, Runs / Runs on, Site, Updated.
 *  `peersKnown`: `hostsById` holds the full overview list. Until then a tile
 *  that needs other hosts (guests, node names) shows a neutral dash. */
export function HostFactTiles({
  row,
  hostsById,
  peersKnown,
  siteName,
}: {
  row: HostOverview;
  hostsById: HostsById;
  peersKnown: boolean;
  siteName?: string;
}) {
  const isVm = row.kind === "virtual";
  const derived = isVm && row.derived_cluster && row.derived_cluster.id !== row.cluster?.id ? row.derived_cluster : null;

  const runs = (() => {
    const needsPeers = isVm ? row.parent_host_ids.length > 0 : row.guest_ids.length > 0;
    if (needsPeers && !peersKnown) return <Tile label={isVm ? "Runs on" : "Runs"} value={none("—")} />;
    if (isVm) return placementTile(row, hostsById);
    const { current, eligible } = guestsOf(row, hostsById);
    return (
      <Tile
        label="Runs"
        value={current.length ? plural(current.length, "VM") : none("no VMs")}
        sub={eligible.length ? `+${eligible.length} eligible (HA)` : undefined}
      />
    );
  })();

  // No interface count: the backend's rule skips overlay networks, a
  // client-side count would include them and disagree with the derived site.
  const siteIds = new Set(row.interfaces.flatMap((i) => (i.network ? [i.network.site_id] : [])));
  const siteSub = row.site_id
    ? "derived from its networks"
    : siteIds.size > 1
      ? "interfaces span several sites"
      : "no interface on a site network";
  // Placed but the sites list is loading (or failed): a neutral dash, never
  // a false "Unplaced".
  const siteValue = row.site_id === null ? none("Unplaced") : siteName ?? none("—");

  const updated = new Date(row.updated_at);

  return (
    <div className="@container mb-5">
      <div className="grid grid-cols-2 @2xl:grid-cols-3 @4xl:grid-cols-5 gap-2.5">
        <Tile
          label="Kind"
          value={row.kind}
          sub={isVm ? "virtual machine" : row.guest_ids.length ? "hypervisor node" : "bare metal"}
        />
        <Tile
          label="Cluster"
          mono={!!row.cluster}
          value={row.cluster ? row.cluster.name : none("none")}
          sub={derived ? `runs on nodes of ${derived.name}` : row.cluster ? "member" : undefined}
        />
        {runs}
        <Tile label="Site" value={siteValue} sub={siteSub} />
        <Tile
          label="Updated"
          value={formatDistanceToNow(updated, { addSuffix: true })}
          sub={format(updated, "PPp")}
        />
      </div>
    </div>
  );
}
