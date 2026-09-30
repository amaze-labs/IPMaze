import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { HardDrive } from "lucide-react";

import type { HostOverview } from "@/api/schemas";
import { DetailsSection } from "@/components/common/DetailsSection";
import { currentNodeId } from "@/lib/hostTree";
import { HostAddresses } from "@/components/hosts/parts/HostAddresses";
import {
  ClusterRefChip,
  KindIcon,
  LabelChips,
  eligibleNodes,
  guestsOf,
  useHostHref,
  type HostsById,
} from "@/components/hosts/parts/HostBits";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const subh = "text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium mb-2";
const linkCls =
  "hover:text-primary-300 transition-colors underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50 rounded-sm";

/** A host as a rounded chip linking to its detail, with an optional note. */
export function HostChip({ host, href, note }: { host: HostOverview; href: string; note?: ReactNode }) {
  return (
    <Link
      to={href}
      className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full border border-foreground/[0.08] bg-content1 hover:border-primary/40 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50"
    >
      <KindIcon kind={host.kind} size={12} />
      <span className="font-mono text-xs text-foreground">{host.hostname}</span>
      {note}
    </Link>
  );
}

const noteCls = "font-mono tabular-nums text-[11px] text-default-400";

/** Physical: the VMs known to run here, then those that can fail over here. */
function RunsOnThisNode({ row, hostsById }: { row: HostOverview; hostsById: HostsById }) {
  const href = useHostHref();
  const { current, eligible } = guestsOf(row, hostsById);
  if (current.length === 0 && eligible.length === 0) return null;

  return (
    <DetailsSection
      title="Runs on this node"
      icon={<HardDrive size={12} />}
      rightSlot={<span className="hidden sm:inline text-[11px] text-default-400">VMs whose current node is {row.hostname}</span>}
      padded={false}
    >
      {current.length === 0 ? (
        <p className="px-5 sm:px-6 py-4 text-sm italic text-default-400">No VM is known to run here right now.</p>
      ) : (
        <ul className="divide-y divide-foreground/[0.05]">
          {current.map((vm) => (
            <li
              key={vm.id}
              className="px-5 sm:px-6 py-2.5 grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_20rem] gap-x-4 gap-y-1.5 items-center"
            >
              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                <KindIcon kind={vm.kind} size={13} />
                <Link to={href(vm.id)} className={`font-mono text-sm font-medium text-foreground ${linkCls}`}>
                  {vm.hostname}
                </Link>
                {vm.cluster && <ClusterRefChip cluster={vm.cluster} />}
                {vm.parent_host_ids.length > 1 && (
                  // Its current node is this one (known): informative, not a
                  // warning — `text-warning` is kept for "current node unknown".
                  <span className="text-[10px] uppercase tracking-wider font-semibold text-default-400">
                    HA: eligible on {plural(vm.parent_host_ids.length, "node")}
                  </span>
                )}
                <LabelChips labels={vm.labels} max={3} />
              </div>
              <HostAddresses row={vm} compact />
            </li>
          ))}
        </ul>
      )}
      {eligible.length > 0 && (
        <div className="px-5 sm:px-6 pt-3 pb-4 border-t border-foreground/[0.05]">
          <div className={subh}>Can fail over here · {eligible.length}</div>
          <div className="flex flex-wrap gap-1.5">
            {eligible.map((vm) => (
              <HostChip
                key={vm.id}
                host={vm}
                href={href(vm.id)}
                note={
                  <span className={noteCls}>
                    {vm.parent_host_id
                      ? `on ${hostsById.get(vm.parent_host_id)?.hostname ?? "another node"}`
                      : "node unknown"}
                  </span>
                }
              />
            ))}
          </div>
        </div>
      )}
    </DetailsSection>
  );
}

/** VM: the eligible nodes, the current one marked — or "current node
 *  unknown" under HA. Never a guessed primary (#133): a VM with one
 *  eligible node can only be there, so that one is current. */
function Placement({ row, hostsById }: { row: HostOverview; hostsById: HostsById }) {
  const href = useHostHref();
  const n = row.parent_host_ids.length;
  if (n === 0) return null;
  const nodes = eligibleNodes(row, hostsById);
  const currentId = currentNodeId(row);
  const derived = row.derived_cluster && row.derived_cluster.id !== row.cluster?.id ? row.derived_cluster : null;

  return (
    <DetailsSection
      title="Placement"
      icon={<HardDrive size={12} />}
      rightSlot={
        n > 1 ? (
          <span className={`text-[10px] uppercase tracking-wider font-semibold ${currentId ? "text-default-400" : "text-warning"}`}>
            HA
          </span>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-2.5">
        <p className="text-sm text-default-500">
          {currentId ? (
            <>
              Runs on <span className="font-mono text-foreground">{hostsById.get(currentId)?.hostname ?? "an unknown node"}</span>
              {n > 1 && <span className="text-default-400"> · eligible on {plural(n, "node")}</span>}
            </>
          ) : (
            <>
              <span className="font-mono text-warning">any of {n}</span>
              <span className="text-default-400"> — current node unknown</span>
            </>
          )}
        </p>
        <div className="flex flex-wrap items-center gap-1.5">
          {nodes.map((node) => (
            <HostChip
              key={node.id}
              host={node}
              href={href(node.id)}
              note={
                <>
                  {node.cluster && <span className={noteCls}>{node.cluster.name}</span>}
                  {node.id === currentId && n > 1 && (
                    <span className="text-[9px] uppercase tracking-wider font-semibold text-primary-300">current</span>
                  )}
                </>
              }
            />
          ))}
          {derived && (
            <span className="inline-flex items-center gap-1.5 text-xs text-default-400">
              nodes of <ClusterRefChip cluster={derived} derived />
            </span>
          )}
        </div>
        {n > 1 && !row.parent_host_id && (
          <p className="text-[11.5px] text-default-400">
            The eligible set is what the HA group allows; IPMaze does not guess which node currently runs the VM — a
            failover would falsify it.
          </p>
        )}
      </div>
    </DetailsSection>
  );
}

/** Placeholder while the full overview list (guests, node names) loads. */
function PlacementSkeleton({ title }: { title: string }) {
  return (
    <DetailsSection title={title} icon={<HardDrive size={12} />}>
      <div className="flex flex-col gap-2.5" aria-busy="true">
        <div className="h-4 w-56 max-w-full rounded-medium bg-content2/60 animate-pulse" />
        <div className="flex gap-1.5">
          <div className="h-7 w-28 rounded-full bg-content2/60 animate-pulse" />
          <div className="h-7 w-28 rounded-full bg-content2/60 animate-pulse" />
        </div>
        <span className="sr-only">Loading placement</span>
      </div>
    </DetailsSection>
  );
}

/** §3.6 item 4, by kind. Omitted when there is nothing to place.
 *  `peersKnown`: `hostsById` holds the full overview list; until then a
 *  section that needs other hosts shows a skeleton, never an empty answer. */
export function HostPlacementSection({
  row,
  hostsById,
  peersKnown,
}: {
  row: HostOverview;
  hostsById: HostsById;
  peersKnown: boolean;
}) {
  const isVm = row.kind === "virtual";
  const needsPeers = isVm ? row.parent_host_ids.length > 0 : row.guest_ids.length > 0;
  if (needsPeers && !peersKnown) return <PlacementSkeleton title={isVm ? "Placement" : "Runs on this node"} />;
  return isVm ? (
    <Placement row={row} hostsById={hostsById} />
  ) : (
    <RunsOnThisNode row={row} hostsById={hostsById} />
  );
}
