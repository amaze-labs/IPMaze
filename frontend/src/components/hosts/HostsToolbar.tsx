/**
 * The hosts list's toolbar (spec §3.2): search with the IP / MAC answer
 * strip, Tree | Flat, Expand / Collapse all (tree) or Group by + phone sort
 * (flat), density; then the site scope and the kind / label /
 * integration-owned pills. Stateless: the page owns every value.
 */
import type { ReactNode, RefObject } from "react";
import { Link } from "react-router-dom";
import { ArrowDownUp, ChevronsDownUp, ChevronsUpDown, Cpu, HardDrive, ListTree, MapPin, RefreshCw, Rows3, Rows4, Search, Table2 } from "lucide-react";

import type { HostKind, Ref, Site } from "@/api/schemas";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem, TextInput } from "@/components/ui/fields";
import type { GroupBy } from "@/lib/hostTree";
import { canonicalIp } from "@/lib/hostSearch";
import { labelColor } from "@/lib/labelColor";
import { cn } from "@/lib/utils";
import type { HostSort, HostSortKey } from "./flat/HostFlatTable";
import { useHostHref } from "./parts/HostBits";
import type { AddressHit, HostsFilters } from "./useHostsFilters";

export type HostsView = "tree" | "flat";
export type HostsDensity = "comfortable" | "compact";

export interface HostsToolbarProps {
  filters: HostsFilters;
  onPatch: (p: Partial<HostsFilters>) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  hit: AddressHit | null;
  onOpenHit: (hostId: string) => void;
  /** Labels carried by at least one host, by name. */
  labels: Ref[];
  sites: Site[];
  view: HostsView;
  onViewChange: (v: HostsView) => void;
  density: HostsDensity;
  onDensityChange: (d: HostsDensity) => void;
  onExpandAll: () => void;
  onCollapseAll: () => void;
  groupBy: GroupBy;
  onGroupByChange: (g: GroupBy) => void;
  sort: HostSort;
  onSortChange: (s: HostSort) => void;
}

const GROUP_OPTIONS: { id: GroupBy; label: string }[] = [
  { id: "none", label: "None" },
  { id: "site", label: "Site" },
  { id: "cluster", label: "Cluster" },
  { id: "node", label: "Hypervisor node" },
];

const SORT_OPTIONS: { id: HostSortKey; label: string }[] = [
  { id: "hostname", label: "Hostname" },
  { id: "kind", label: "Kind" },
  { id: "site", label: "Site" },
  { id: "cluster", label: "Cluster" },
  { id: "ip", label: "IP" },
  { id: "updated", label: "Updated" },
];

/** The picker's "every site" item: never a real site id (those are UUIDs). */
const ALL_SITES = "__all__";

function Segmented<T extends string>({
  label,
  value,
  onChange,
  options,
  className,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: { id: T; label: string; icon?: ReactNode }[];
  className?: string;
}) {
  return (
    // Plain toggle buttons in a labelled group: each one is its own tab
    // stop and says whether it is on. A radiogroup would promise the arrow
    // keys, which two or four options do not need.
    <div role="group" aria-label={label} className={cn("inline-flex h-10 shrink-0 items-center gap-0.5 rounded-full border border-foreground/[0.08] bg-foreground/[0.03] p-1", className)}>
      {options.map((o) => {
        const on = o.id === value;
        return (
          <button
            key={o.id}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(o.id)}
            className={cn(
              "inline-flex h-full items-center gap-1.5 rounded-full px-3 text-xs font-medium whitespace-nowrap transition-colors",
              "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60",
              on ? "bg-primary/15 text-foreground" : "text-default-500 hover:text-foreground"
            )}
          >
            {o.icon}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

function Pill({ on, onToggle, children }: { on: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onToggle}
      className={cn(
        "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs whitespace-nowrap transition-colors",
        "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60",
        on
          ? "border-primary/60 bg-primary/10 text-foreground"
          : "border-foreground/[0.08] text-default-500 hover:border-foreground/20 hover:text-foreground"
      )}
    >
      {children}
    </button>
  );
}

const groupLabel = "text-[10px] font-medium uppercase tracking-[0.18em] text-default-400 shrink-0";

/** "10.10.20.43 is eth0 on k8s-w-03 (Servers · VLAN 20)" / "no host owns …". */
function AnswerStrip({ hit, onOpen }: { hit: AddressHit; onOpen: (hostId: string) => void }) {
  const hostHref = useHostHref();
  const mono = "font-mono font-medium tabular-nums text-foreground";
  if (!hit.owner) {
    return (
      <>
        <span className="text-warning">no host owns</span> <span className={mono}>{hit.query}</span>
      </>
    );
  }
  const { host, iface } = hit.owner;
  const net = iface.network;
  const where = net
    ? [net.description || net.subnet, net.vlan !== null ? `VLAN ${net.vlan}` : net.description ? net.subnet : null]
        .filter(Boolean)
        .join(" · ")
    : "no network";
  return (
    <>
      <span className={mono}>{canonicalIp(hit.query) ? iface.ip : (iface.mac ?? hit.query)}</span> is{" "}
      <code className="rounded-small bg-foreground/[0.06] px-1 font-mono text-foreground">{iface.name}</code> on{" "}
      {hit.hidden ? (
        // Not drawn, so there is no panel to open under it: go to the host.
        <Link
          to={hostHref(host.id)}
          className="font-mono font-medium text-primary-300 hover:underline focus-visible:outline-none focus-visible:underline"
        >
          {host.hostname}
        </Link>
      ) : (
        <button
          type="button"
          onClick={() => onOpen(host.id)}
          className="font-mono font-medium text-primary-300 hover:underline focus-visible:outline-none focus-visible:underline"
        >
          {host.hostname}
        </button>
      )}{" "}
      ({where})
      {hit.hidden && <span className="text-default-400"> — hidden by the current filters</span>}
    </>
  );
}

export function HostsToolbar(p: HostsToolbarProps) {
  const { filters, onPatch } = p;
  const q = filters.search;
  const toggleLabel = (id: string) =>
    onPatch({ labelIds: filters.labelIds.includes(id) ? filters.labelIds.filter((x) => x !== id) : [...filters.labelIds, id] });
  const toggleKind = (k: HostKind) => onPatch({ kind: filters.kind === k ? null : k });
  const sortedSites = [...p.sites].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  const nextDensity = p.density === "compact" ? "comfortable" : "compact";

  return (
    <div className="mb-4 flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <TextInput
          ref={p.searchRef}
          aria-label="Search hosts"
          placeholder="Search hostname, IP, MAC or label"
          value={q}
          onValueChange={(v) => onPatch({ search: v })}
          isClearable
          startContent={<Search size={16} />}
          endContent={
            q ? undefined : (
              <kbd className="hidden rounded-small border border-foreground/[0.1] px-1.5 font-mono text-[11px] text-default-400 md:inline">/</kbd>
            )
          }
          inputClassName={/^[\d.:a-fA-F-]+$/.test(q.trim()) && /\d/.test(q) ? "font-mono text-[13px] tabular-nums" : undefined}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          className="w-full min-w-0 md:w-auto md:min-w-[260px] md:flex-1"
        />
        <Segmented
          label="View"
          value={p.view}
          onChange={p.onViewChange}
          options={[
            { id: "tree", label: "Tree", icon: <ListTree size={14} aria-hidden /> },
            { id: "flat", label: "Flat", icon: <Table2 size={14} aria-hidden /> },
          ]}
        />
        {p.view === "tree" ? (
          <>
            <Button variant="ghost" size="sm" startContent={<ChevronsUpDown size={14} />} onPress={p.onExpandAll} aria-label="Expand all">
              <span className="max-sm:hidden">Expand all</span>
            </Button>
            <Button variant="ghost" size="sm" startContent={<ChevronsDownUp size={14} />} onPress={p.onCollapseAll} aria-label="Collapse all">
              <span className="max-sm:hidden">Collapse all</span>
            </Button>
          </>
        ) : (
          <>
            <span className={cn(groupLabel, "max-lg:hidden")}>Group by</span>
            <Segmented label="Group by" value={p.groupBy} onChange={p.onGroupByChange} options={GROUP_OPTIONS} className="max-md:hidden" />
            <SelectInput
              aria-label="Group by"
              size="sm"
              value={p.groupBy}
              onChange={(k) => k != null && p.onGroupByChange(String(k) as GroupBy)}
              startContent={<Rows3 size={13} className="text-default-400" />}
              className="w-[150px] md:hidden"
            >
              {GROUP_OPTIONS.map((o) => (
                <SelectItem key={o.id} id={o.id} textValue={o.id === "none" ? "No grouping" : o.label}>
                  {o.id === "none" ? "No grouping" : o.label}
                </SelectItem>
              ))}
            </SelectInput>
            {/* The table's column headers sort on desktop; phones have cards. */}
            <SelectInput
              aria-label="Sort hosts"
              size="sm"
              value={p.sort.key}
              onChange={(k) => {
                if (k == null) return;
                const key = String(k) as HostSortKey;
                p.onSortChange({ key, dir: key === "updated" ? "desc" : "asc" });
              }}
              startContent={<ArrowDownUp size={13} className="text-default-400" />}
              className="w-[130px] md:hidden"
            >
              {SORT_OPTIONS.map((o) => (
                <SelectItem key={o.id} id={o.id} textValue={o.label}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectInput>
          </>
        )}
        <Button
          variant="outline"
          size="sm"
          isIconOnly
          aria-label="Compact rows"
          aria-pressed={p.density === "compact"}
          onPress={() => p.onDensityChange(nextDensity)}
          className={cn("ml-auto md:ml-0", p.density === "compact" && "border-primary/60 bg-primary/10")}
        >
          {p.density === "compact" ? <Rows4 size={15} /> : <Rows3 size={15} />}
        </Button>
      </div>

      {p.hit && (
        <p aria-live="polite" className="px-1 text-xs leading-relaxed text-default-400">
          <AnswerStrip hit={p.hit} onOpen={p.onOpenHit} />
        </p>
      )}

      <div className="flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center">
        {/* The ?site= scope, visible and clearable; "All sites" is an item
            too, so clearing works from a phone. */}
        <SelectInput
          aria-label="Filter by site"
          size="sm"
          placeholder="All sites"
          value={filters.siteId}
          onChange={(k) => p.onPatch({ siteId: k == null || k === ALL_SITES ? null : String(k) })}
          isClearable
          isDisabled={p.sites.length === 0}
          startContent={<MapPin size={13} className="text-default-400" />}
          className="w-full md:w-52 md:shrink-0"
        >
          {[
            <SelectItem key={ALL_SITES} id={ALL_SITES} textValue="All sites">
              All sites
            </SelectItem>,
            ...sortedSites.map((s) => (
              <SelectItem key={s.id} id={s.id} textValue={s.name}>
                {s.name}
              </SelectItem>
            )),
          ]}
        </SelectInput>
        <div className="-mx-4 flex min-w-0 items-center gap-1.5 overflow-x-auto px-4 pb-0.5 md:mx-0 md:flex-1 md:flex-wrap md:overflow-visible md:px-0 md:pb-0">
          <span className={groupLabel}>Kind</span>
          <Pill on={filters.kind === "physical"} onToggle={() => toggleKind("physical")}>
            <HardDrive size={13} aria-hidden /> Physical
          </Pill>
          <Pill on={filters.kind === "virtual"} onToggle={() => toggleKind("virtual")}>
            <Cpu size={13} className="text-secondary" aria-hidden /> Virtual
          </Pill>
          {p.labels.length > 0 && <span className={cn(groupLabel, "ml-2")}>Labels</span>}
          {p.labels.map((l) => (
            <Pill key={l.id} on={filters.labelIds.includes(l.id)} onToggle={() => toggleLabel(l.id)}>
              <span aria-hidden className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: labelColor(l.id).color }} />
              {l.name}
            </Pill>
          ))}
          <span className="ml-2" />
          <Pill on={filters.mirrored} onToggle={() => onPatch({ mirrored: !filters.mirrored })}>
            <RefreshCw size={12} className="text-secondary" aria-hidden /> Integration-owned
          </Pill>
        </div>
      </div>
    </div>
  );
}
