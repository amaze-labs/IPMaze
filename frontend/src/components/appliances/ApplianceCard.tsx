import { Link } from "react-router-dom";
import { ArrowRight, Wifi } from "lucide-react";

import type { ApplianceOverview } from "@/api/schemas";
import { FrontPanel } from "@/components/appliances/FrontPanel";
import { ApplianceKindIcon, KindChip, SyncedChip } from "@/components/appliances/parts";
import { peerLabel, portsInUse, uplinkPort } from "@/lib/appliances";

/** One appliance: what it is, where it is managed, its front panel (or, for
 *  an AP, what it broadcasts) and what it is uplinked to. */
export function ApplianceCard({ a }: { a: ApplianceOverview }) {
  const used = portsInUse(a);
  const up = uplinkPort(a);
  const isAp = a.kind === "ap";
  return (
    <Link
      to={`/appliances/${a.id}`}
      className="flex min-w-0 flex-col gap-3 rounded-[22px] border border-foreground/[0.06] bg-content1/70 p-4 transition-colors hover:border-foreground/[0.14] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60"
    >
      <div className="flex min-w-0 items-center gap-2">
        <ApplianceKindIcon kind={a.kind} />
        <span className="truncate font-mono text-base font-semibold">{a.name}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {a.external_source && <SyncedChip source={a.external_source} />}
          <KindChip kind={a.kind} />
        </span>
      </div>
      <p className="-mt-1.5 truncate text-[12.5px] text-default-400">
        {a.model ?? "—"}
        {" · "}
        {a.management_ip ? <span className="font-mono text-appliance">{a.management_ip}</span> : "no management IP"}
      </p>

      {isAp ? (
        <div className="flex flex-wrap gap-1.5">
          {a.wifis.map((w) => (
            <span key={w.id} className="inline-flex h-5 items-center gap-1 rounded-full border border-foreground/[0.08] px-2 font-mono text-[11px] text-default-500">
              <Wifi size={10} aria-hidden />
              {w.name}
            </span>
          ))}
          {a.wifis.length === 0 && <span className="text-xs text-default-400">Broadcasts nothing recorded</span>}
        </div>
      ) : (
        <FrontPanel appliance={a} size="sm" />
      )}

      <div className="mt-auto flex flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-foreground/[0.06] pt-2.5 text-xs text-default-400">
        {isAp ? (
          <span className="truncate">
            {up?.peer ? (
              <>
                uplink → <span className="font-mono text-default-600">{peerLabel(up.peer)}</span>
              </>
            ) : (
              "uplink not connected"
            )}
          </span>
        ) : (
          <>
            <span>
              <span className="font-mono tabular-nums text-default-600">
                {used}/{a.ports.length}
              </span>{" "}
              ports in use
            </span>
            {a.ports.length > 0 && (
              <span aria-hidden className="h-1 w-14 overflow-hidden rounded-full bg-foreground/[0.06]">
                <span className="block h-full bg-success" style={{ width: `${Math.round((used / a.ports.length) * 100)}%` }} />
              </span>
            )}
            {up?.peer?.kind === "appliance" && (
              <span className="ml-auto inline-flex items-center gap-1 font-mono text-default-600">
                <ArrowRight size={12} aria-hidden className="text-default-400" />
                {up.peer.appliance_name}
              </span>
            )}
          </>
        )}
      </div>
    </Link>
  );
}
