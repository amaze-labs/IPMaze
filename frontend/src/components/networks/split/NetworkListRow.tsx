import type { ReactNode, Ref } from "react";
import { Check, Copy, CopyPlus, Plus } from "lucide-react";

import type { Network, NetworkUsage, Site } from "@/api/schemas";
import { useCopyOnClick } from "@/components/common/CopyableValue";
import { Tooltip } from "@/components/ui/Tooltip";
import { allocatedOf, utilizationPercent, utilizationTone } from "@/lib/utilization";
import { cn } from "@/lib/utils";

export interface NetworkListRowProps {
  network: Network;
  usage?: NetworkUsage;
  site?: Site;
  selected: boolean;
  /** Flat sorts: a site pill keeps cross-site comparison readable. */
  showSite: boolean;
  /** Under a supernet header: indented on a tree line. */
  nested: boolean;
  /** An overlay route matches this network exactly. */
  advertised: boolean;
  /** This network IS an overlay's own address space. */
  overlay: boolean;
  /** The row is the listbox's roving tab stop (its actions are tabbable too). */
  tabStop?: boolean;
  onSelect: () => void;
  /** Omitted without write access: the "add host" action is not rendered. */
  onAddHostAt?: (ip: string | null) => void;
  /** The option button, for the pane's keyboard focus handling. */
  ref?: Ref<HTMLButtonElement>;
}

const TONE_FILL = {
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
} as const;

function Pill({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex h-[18px] shrink-0 items-center whitespace-nowrap rounded-full border px-1.5 text-[11px] leading-none",
        className
      )}
    >
      {children}
    </span>
  );
}

const ACTION =
  "grid h-6 w-6 place-items-center rounded-small text-default-400 transition-colors " +
  "hover:bg-content3 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60";

/**
 * One network in the list pane. The row itself is the `option` button; the
 * quick actions are its siblings (absolute, top right) so no <button> ever
 * nests inside another.
 */
export function NetworkListRow({
  network,
  usage,
  site,
  selected,
  showSite,
  nested,
  advertised,
  overlay,
  tabStop = false,
  onSelect,
  onAddHostAt,
  ref,
}: NetworkListRowProps) {
  const cidr = useCopyOnClick(network.subnet);
  const nextIp = usage?.next_ip ?? null;
  const next = useCopyOnClick(nextIp ?? "");

  const pct = usage ? utilizationPercent(usage) : 0;
  const allocated = usage ? allocatedOf(usage) : 0;
  const usable = usage?.usable ?? 0;
  // Pool addresses nobody owns. Server side `usable` already leaves out the
  // network/broadcast endpoints and `free = usable - allocated - pool_free`,
  // so the difference below IS the unowned pool (no reserved addresses in
  // it). It can only come out smaller, never larger, when a stale row sits
  // outside the network or on an endpoint (counted here, not server side).
  const poolFree = usage
    ? Math.max(0, Math.min(usage.dhcp_pool, usable - allocated - usage.free))
    : 0;
  const allocW = usable > 0 ? Math.min(100, (allocated / usable) * 100) : 0;
  const poolW = usable > 0 ? Math.min(100 - allocW, (poolFree / usable) * 100) : 0;
  // Full is a fact, not a rounded percentage: 253/254 rounds to 100% while
  // next-ip still hands out an address. Danger follows the same fact; the
  // warning band stays percent-based.
  const full = usage != null && (usage.next_ip == null || allocated >= usable);
  const tone = full ? "danger" : utilizationTone(pct) === "success" ? "success" : "warning";

  const barTitle = usage
    ? `${allocated.toLocaleString()} allocated` +
      (usage.dhcp_pool > 0
        ? `, DHCP pool of ${usage.dhcp_pool.toLocaleString()} (${usage.dhcp_clients} DHCP interfaces)`
        : "") +
      `, ${usage.free.toLocaleString()} free of ${usable.toLocaleString()} usable`
    : "Usage not loaded yet";

  const actionTab = tabStop ? 0 : -1;

  return (
    <div className={cn("group relative mr-2", nested && "ml-4 border-l border-foreground/[0.08]")}>
      <button
        ref={ref}
        type="button"
        role="option"
        aria-selected={selected}
        tabIndex={tabStop ? 0 : -1}
        data-network-id={network.id}
        onClick={onSelect}
        className={cn(
          "flex w-full scroll-mt-10 flex-col gap-1 rounded-r-medium border-l-2 py-2 pr-3 text-left transition-colors",
          "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary/50",
          // Nested: the row's own 2px edge sits ON the wrapper's tree line
          // (-1px), so a selected row shows one line, not two side by side.
          nested ? "-ml-px w-[calc(100%+1px)] pl-3" : "pl-4",
          selected
            ? "border-primary bg-primary/[0.06]"
            : "border-transparent hover:bg-foreground/[0.04]"
        )}
      >
        <span className="flex min-h-5 min-w-0 items-center gap-1.5 pr-20">
          <span className="truncate font-mono text-[13px] font-medium tabular-nums tracking-tight text-foreground">
            {network.subnet}
          </span>
          {network.vlan != null && (
            <Pill className="border-foreground/[0.1] font-mono tabular-nums text-default-400">
              VLAN {network.vlan}
            </Pill>
          )}
          {overlay && <Pill className="border-secondary/40 text-secondary">overlay</Pill>}
          {/* Same tones as the detail header: overlay = secondary, advertised = accent. */}
          {advertised && <Pill className="border-primary/40 text-primary">advertised</Pill>}
          {showSite && site && (
            <Pill className="max-w-[9rem] truncate border-foreground/[0.1] text-default-500">
              <span className="truncate">{site.name}</span>
            </Pill>
          )}
          {full && <Pill className="border-danger/40 bg-danger/10 text-danger">Full</Pill>}
        </span>

        <span className="flex min-w-0 items-center gap-2 text-xs">
          {network.description ? (
            <span className="min-w-0 flex-1 truncate text-default-500">{network.description}</span>
          ) : (
            <span className="min-w-0 flex-1 truncate italic text-default-400">No description</span>
          )}
          <span
            title={barTitle}
            aria-hidden
            className="flex h-1 w-[72px] shrink-0 overflow-hidden rounded-full bg-content3"
          >
            <span className={cn("h-full", TONE_FILL[tone])} style={{ width: `${allocW}%` }} />
            {poolW > 0 && <span className="h-full bg-secondary/40" style={{ width: `${poolW}%` }} />}
          </span>
          <span className="min-w-[58px] shrink-0 text-right font-mono text-[11px] tabular-nums text-default-500">
            {usage ? `${allocated.toLocaleString()}/${usable.toLocaleString()}` : "—"}
          </span>
        </span>
      </button>

      <div
        className={cn(
          "absolute right-2 top-1.5 flex items-center gap-0.5 transition-opacity",
          "opacity-0 focus-within:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100",
          selected && "opacity-100"
        )}
      >
        <Tooltip content={cidr.copied ? "Copied" : `Copy ${network.subnet}`} delay={400}>
          <button
            type="button"
            tabIndex={actionTab}
            aria-label={`Copy CIDR ${network.subnet}`}
            className={ACTION}
            onClick={(e) => {
              e.stopPropagation();
              void cidr.copy(e);
            }}
          >
            {cidr.copied ? <Check size={13} className="text-success" /> : <Copy size={13} />}
          </button>
        </Tooltip>

        <Tooltip
          content={
            nextIp == null
              ? usage
                ? "Network is full"
                : "Usage not loaded yet"
              : next.copied
                ? "Copied"
                : `Copy next free ${nextIp}`
          }
          delay={400}
        >
          <button
            type="button"
            tabIndex={actionTab}
            // aria-disabled, not `disabled`: a disabled button swallows the
            // hover and focus the tooltip needs to explain why.
            aria-disabled={nextIp == null}
            aria-label={nextIp ? `Copy next free address ${nextIp}` : "No free address: network is full"}
            className={cn(ACTION, nextIp == null && "cursor-not-allowed opacity-40 hover:bg-transparent hover:text-default-400")}
            onClick={(e) => {
              e.stopPropagation();
              if (nextIp == null) {
                e.preventDefault();
                return;
              }
              void next.copy(e);
            }}
          >
            {next.copied ? <Check size={13} className="text-success" /> : <CopyPlus size={13} />}
          </button>
        </Tooltip>

        {onAddHostAt && (
          <Tooltip content={nextIp ? `Add host at ${nextIp}` : "Add host on this network"} delay={400}>
            <button
              type="button"
              tabIndex={actionTab}
              aria-label={nextIp ? `Add host at ${nextIp}` : `Add host on ${network.subnet}`}
              className={ACTION}
              onClick={(e) => {
                e.stopPropagation();
                onAddHostAt(nextIp);
              }}
            >
              <Plus size={13} />
            </button>
          </Tooltip>
        )}
      </div>
    </div>
  );
}
