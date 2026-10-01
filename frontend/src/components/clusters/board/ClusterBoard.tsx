import { Link } from "react-router-dom";

import type { HostOverview } from "@/api/schemas";
import { KindIcon } from "@/components/hosts/parts/HostBits";
import { placeGuests, type ClusterFacts } from "@/lib/clusterBoard";
import { clusterColor } from "@/lib/clusterColor";
import { cn, plural } from "@/lib/utils";

const eyebrow = "text-[10px] font-medium uppercase tracking-[0.18em] text-default-400";

export const firstIp = (h: HostOverview) => h.interfaces.find((i) => i.ip)?.ip ?? null;

export function Swatch({ id, className }: { id: string; className?: string }) {
  return <span aria-hidden className={cn("h-2.5 w-2.5 shrink-0 rounded-[3px]", className)} style={{ background: clusterColor(id).color }} />;
}

/** A host as a block, washed in the colour of ITS OWN cluster. */
function Block({ host, lit, end }: { host: HostOverview; lit: boolean; end?: string | null }) {
  const c = host.cluster ? clusterColor(host.cluster.id) : null;
  return (
    <Link
      to={`/hosts/${host.id}`}
      className={cn(
        "flex h-8 min-w-0 items-center gap-2 rounded-[10px] border px-2.5 font-mono text-[12.5px] transition-opacity hover:brightness-125",
        !c && "border-foreground/[0.08] bg-foreground/[0.04]",
        !lit && "opacity-30"
      )}
      style={c ? { borderColor: c.borderColor, background: c.fill } : undefined}
    >
      <KindIcon kind={host.kind} size={13} className="text-default-400" />
      <span className="truncate">{host.hostname}</span>
      <span className="ml-auto shrink-0 text-[10.5px]" style={c ? { color: c.color } : undefined}>
        {end !== undefined ? end : (host.cluster?.name ?? <span className="text-default-400">no cluster</span>)}
      </span>
    </Link>
  );
}

function Band({ f, selectedId, siteName }: { f: ClusterFacts; selectedId: string | null; siteName: (id: string) => string | undefined }) {
  const { nodes, unknown } = placeGuests(f);
  const own = selectedId === f.cluster.id;
  const lit = (vm: HostOverview) => !selectedId || own || vm.cluster?.id === selectedId;
  const byId = new Map(f.members.map((m) => [m.id, m.hostname]));
  return (
    <div className="mb-4 rounded-[22px] border border-foreground/[0.06] bg-content1/70 p-4">
      <div className="mb-3.5 flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <Swatch id={f.cluster.id} />
        <Link to={`/clusters/${f.cluster.id}`} className="font-mono text-[15px] font-semibold hover:underline">
          {f.cluster.name}
        </Link>
        {f.cluster.description && <span className="min-w-0 flex-1 truncate text-[12.5px] text-default-400">{f.cluster.description}</span>}
        <span className="ml-auto text-xs text-default-400 max-sm:ml-0 max-sm:basis-full">
          {plural(f.members.length, "node")} · {plural(f.guests.length, "guest")}
          {f.siteIds.length > 0 && ` · ${f.siteIds.map((id) => siteName(id) ?? "—").join(", ")}`}
        </span>
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-2.5">
        {nodes.map(({ node, vms }) => (
          <div key={node.id} className="min-w-0 rounded-2xl border border-foreground/[0.08] bg-content1 p-2.5">
            <Link
              to={`/hosts/${node.id}`}
              className={cn("flex items-center gap-2 px-0.5 pb-1.5 font-mono text-[12.5px] font-medium hover:underline", selectedId && !own && "opacity-30")}
            >
              <KindIcon kind={node.kind} size={13} className="text-default-400" />
              <span className="truncate">{node.hostname}</span>
              <span className="ml-auto text-[11px] font-normal text-default-400">{firstIp(node)}</span>
            </Link>
            <div className="flex flex-col gap-1.5">
              {vms.map((vm) => (
                <Block key={vm.id} host={vm} lit={lit(vm)} />
              ))}
              {vms.length === 0 && <p className="px-0.5 py-1 text-xs text-default-400">No VM known to run here</p>}
            </div>
          </div>
        ))}
      </div>
      {unknown.map((vm) => (
        <div key={vm.id} className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-2xl border border-dashed border-foreground/[0.1] px-3 py-2.5 text-[12.5px] text-default-400">
          <span className="min-w-[180px]">
            <Block host={vm} lit={lit(vm)} />
          </span>
          current node unknown · eligible on {vm.parent_host_ids.map((id) => byId.get(id) ?? "—").join(", ")}
        </div>
      ))}
    </div>
  );
}

function OtherCard({ f, selectedId, siteName }: { f: ClusterFacts; selectedId: string | null; siteName: (id: string) => string | undefined }) {
  const lit = !selectedId || selectedId === f.cluster.id;
  return (
    <div className={cn("min-w-0 rounded-[18px] border border-foreground/[0.06] bg-content1/70 p-3.5 transition-opacity", !lit && "opacity-35")}>
      <div className="mb-2.5 flex items-center gap-2">
        <Swatch id={f.cluster.id} />
        <Link to={`/clusters/${f.cluster.id}`} className="whitespace-nowrap font-mono text-sm font-semibold hover:underline">
          {f.cluster.name}
        </Link>
        <span className="ml-auto truncate text-[11.5px] text-default-400">
          {f.siteIds.map((id) => siteName(id) ?? "—").join(", ") || "no site"}
        </span>
      </div>
      <div className="flex flex-col gap-1.5">
        {f.members.map((m) => (
          <Block key={m.id} host={m} lit end={firstIp(m)} />
        ))}
        {f.members.length === 0 && (
          <p className="rounded-[10px] border border-dashed border-foreground/[0.1] px-2.5 py-1.5 text-xs text-default-400">No members yet</p>
        )}
      </div>
    </div>
  );
}

/** The whole cluster inventory at once: hypervisors as node columns with
 *  their guests inside, every other cluster as a card. A selection dims
 *  everything that is not that cluster. */
export function ClusterBoard({
  hypervisors,
  others,
  selectedId,
  siteName,
}: {
  hypervisors: ClusterFacts[];
  others: ClusterFacts[];
  selectedId: string | null;
  siteName: (id: string) => string | undefined;
}) {
  return (
    <div className="min-w-0">
      {hypervisors.length > 0 && (
        <>
          <div className="mb-2.5 mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
            <h2 className={eyebrow}>Hypervisors</h2>
            <span className="ml-auto text-xs text-default-400 max-sm:ml-0 max-sm:basis-full">
              VMs sit on the node they run on, coloured by their own cluster
            </span>
          </div>
          {hypervisors.map((f) => (
            <Band key={f.cluster.id} f={f} selectedId={selectedId} siteName={siteName} />
          ))}
        </>
      )}
      {others.length > 0 && (
        <>
          {hypervisors.length > 0 && (
            <div className="mb-2.5 mt-5 flex items-center gap-2">
              <h2 className={eyebrow}>Other clusters</h2>
              <span className="ml-auto font-mono text-xs text-default-400">{others.length}</span>
            </div>
          )}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3">
            {others.map((f) => (
              <OtherCard key={f.cluster.id} f={f} selectedId={selectedId} siteName={siteName} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
