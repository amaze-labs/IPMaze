import type { KeyboardEvent, ReactNode } from "react";
import { Link } from "react-router-dom";
import { buttonVariants } from "@heroui/react";
import { ExternalLink, Pencil, RefreshCw } from "lucide-react";

import type { HostOverview } from "@/api/schemas";
import { CopyableValue } from "@/components/common/CopyableValue";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Button } from "@/components/ui/Button";
import {
  ClusterRefChip,
  KindIcon,
  eligibleNodes,
  guestsOf,
  useHostHref,
  type HostsById,
} from "./parts/HostBits";
import { HostInterfacesTable, type SiteNameOf } from "./parts/HostInterfacesTable";

export interface HostInlinePanelProps {
  row: HostOverview;
  hostsById: HostsById;
  siteName: SiteNameOf;
  onEdit: (row: HostOverview) => void;
  canWrite: boolean;
  /** The editor is waiting on its pickers: Edit spins. */
  editPending?: boolean;
}

/** Keys the tree/table under the panel navigate with: kept inside the panel
 *  so moving through its links does not also move the row selection. Every
 *  other key (`/`, Esc) still reaches the page. */
const NAV_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Enter", " ", "Home", "End"]);

const sec = "text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium mt-4 mb-1.5";

/** A guest's first address: its first IP, or "dhcp" when that is all it has. */
function firstAddress(h: HostOverview): string | null {
  const withIp = h.interfaces.find((i) => i.ip);
  if (withIp?.ip) return withIp.ip;
  return h.interfaces.some((i) => i.addressing === "dhcp") ? "dhcp" : null;
}

function HostRefChip({
  host,
  href,
  mark,
  withAddress = false,
}: {
  host: HostOverview;
  href: string;
  mark?: ReactNode;
  withAddress?: boolean;
}) {
  const addr = withAddress ? firstAddress(host) : null;
  return (
    <Link
      to={href}
      className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full border border-foreground/[0.08] bg-content1 hover:border-primary/40 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50"
    >
      <KindIcon kind={host.kind} size={12} />
      <span className="font-mono text-xs text-foreground">{host.hostname}</span>
      {addr && (
        <span className={`font-mono tabular-nums text-[11px] ${addr === "dhcp" ? "text-secondary" : "text-default-400"}`}>
          {addr}
        </span>
      )}
      {mark}
    </Link>
  );
}

function Placement({ row, hostsById }: { row: HostOverview; hostsById: HostsById }) {
  const href = useHostHref();

  if (row.kind === "virtual") {
    const nodes = eligibleNodes(row, hostsById);
    const currentId =
      row.parent_host_id ?? (row.parent_host_ids.length === 1 ? row.parent_host_ids[0] : null);
    const derived = row.derived_cluster && row.derived_cluster.id !== row.cluster?.id ? row.derived_cluster : null;
    return (
      <>
        <div className={sec}>Runs on</div>
        {row.parent_host_ids.length === 0 ? (
          <p className="text-xs text-default-400 italic">No placement recorded.</p>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            {nodes.map((n) => (
              <HostRefChip
                key={n.id}
                host={n}
                href={href(n.id)}
                mark={
                  n.id === currentId && row.parent_host_ids.length > 1 ? (
                    <span className="text-[9px] uppercase tracking-wider font-semibold text-primary-300">current</span>
                  ) : undefined
                }
              />
            ))}
            {currentId === null && (
              <span className="text-xs text-warning">current node unknown — HA</span>
            )}
            {derived && (
              <span className="inline-flex items-center gap-1.5 text-xs text-default-400">
                nodes of <ClusterRefChip cluster={derived} derived />
              </span>
            )}
          </div>
        )}
      </>
    );
  }

  if (row.guest_ids.length === 0) return null;
  const { current, eligible } = guestsOf(row, hostsById);
  return (
    <>
      <div className={sec}>Runs · {current.length}</div>
      {current.length ? (
        <div className="flex flex-wrap gap-1.5">
          {current.map((g) => (
            <HostRefChip key={g.id} host={g} href={href(g.id)} withAddress />
          ))}
        </div>
      ) : (
        <p className="text-xs text-default-400 italic">No VM is known to run here right now.</p>
      )}
      {eligible.length > 0 && (
        <>
          <div className={sec}>Can fail over here · {eligible.length}</div>
          <div className="flex flex-wrap gap-1.5">
            {eligible.map((g) => (
              <HostRefChip key={g.id} host={g} href={href(g.id)} withAddress />
            ))}
          </div>
        </>
      )}
    </>
  );
}

/**
 * The read surface a row click opens under the row (§3.5), in both the tree
 * and the flat table. Read-only: the only ways out are Open details and Edit
 * — wiring actions stay on the detail page.
 */
export function HostInlinePanel({ row, hostsById, siteName, onEdit, canWrite, editPending = false }: HostInlinePanelProps) {
  const href = useHostHref();
  const site = row.site_id ? siteName(row.site_id) : undefined;
  const meta = [row.kind, row.cluster?.name, row.site_id ? site : "Unplaced"].filter(Boolean).join(" · ");

  return (
    // Clicks and navigation keys stay inside: the row under which this is
    // rendered toggles the panel on click and moves the selection on arrows.
    <div
      className="bg-primary/[0.06] shadow-[inset_3px_0_0_var(--accent)] px-4 pt-3 pb-4 md:pl-10"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e: KeyboardEvent) => {
        if (NAV_KEYS.has(e.key)) e.stopPropagation();
      }}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {/* Copyable here: on phones the rows have no hover actions, and
            this header is where a tap lands (the networks are links in
            the interfaces below). */}
        <CopyableValue value={row.hostname} kind="hostname" className="font-mono text-[15px] font-medium text-foreground" />
        <span className="text-xs text-default-500">{meta}</span>
        <span className="flex gap-1.5 w-full sm:w-auto sm:ml-auto">
          <Link to={href(row.id)} className={buttonVariants({ variant: "outline", size: "sm" })}>
            <ExternalLink size={13} />
            Open details
          </Link>
          <ReadOnlyTooltip show={!canWrite}>
            <Button
              variant="outline"
              size="sm"
              isDisabled={!canWrite}
              isLoading={editPending}
              onPress={() => onEdit(row)}
              startContent={<Pencil size={13} />}
            >
              Edit
            </Button>
          </ReadOnlyTooltip>
        </span>
      </div>

      {row.external_source && (
        <div className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-secondary/40 bg-secondary/10 px-2.5 py-1 text-[11.5px] text-foreground">
          <RefreshCw size={12} className="text-secondary" aria-hidden />
          Mirrored by {row.external_source} — manual edits are overwritten on its next sync
        </div>
      )}

      {row.description ? (
        <p className="mt-2 max-w-3xl text-sm text-default-500">{row.description}</p>
      ) : (
        <p className="mt-2 text-sm italic text-default-400">No description</p>
      )}

      <div className={sec}>Interfaces · {row.interfaces.length}</div>
      <HostInterfacesTable row={row} siteName={siteName} />

      <Placement row={row} hostsById={hostsById} />
    </div>
  );
}
