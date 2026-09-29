import { useMemo } from "react";
import { Boxes, Filter, Search, Server, X } from "lucide-react";

import { Host, Site } from "@/api/schemas";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem, TextInput } from "@/components/ui/fields";

export interface ClustersFilters {
  search: string;
  membership: "all" | "with-members" | "empty";
  // Host id — when set, only clusters that contain this host pass.
  hostsContains: string | null;
  // Site id — a cluster passes when at least one of its member hosts or
  // VIPs sits in that site. A cluster has no site of its own (it can be
  // stretched across several), so the page derives the set per cluster.
  siteId: string | null;
}

export const emptyClustersFilters: ClustersFilters = {
  search: "",
  membership: "all",
  hostsContains: null,
  siteId: null,
};

interface ClustersFilterBarProps {
  value: ClustersFilters;
  onChange: (filters: ClustersFilters) => void;
  hosts: Host[];
  sites: Site[];
}

export function ClustersFilterBar({
  value,
  onChange,
  hosts,
  sites,
}: ClustersFilterBarProps) {
  const sortedHosts = useMemo(
    () =>
      [...hosts].sort((a, b) =>
        a.hostname.localeCompare(b.hostname, undefined, { sensitivity: "base" })
      ),
    [hosts]
  );
  const sortedSites = useMemo(
    () =>
      [...sites].sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
      ),
    [sites]
  );

  const isFiltered =
    value.search.trim() !== "" ||
    value.membership !== "all" ||
    value.hostsContains !== null ||
    value.siteId !== null;

  const update = (patch: Partial<ClustersFilters>) =>
    onChange({ ...value, ...patch });

  return (
    <div className="mb-5 flex flex-wrap items-center gap-2">
      {/* Search */}
      <TextInput
        aria-label="Search clusters"
        placeholder="Search cluster name or description…"
        value={value.search}
        onValueChange={(v) => update({ search: v })}
        startContent={<Search size={16} className="text-default-400" />}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck="false"
        isClearable
        onClear={() => update({ search: "" })}
        className="basis-full sm:basis-0 sm:flex-1 sm:min-w-[220px]"
      />

      {/* Site — same slot and glyph as the other filter bars. A cluster
          matches when any member host or VIP is in the site, so a
          stretched cluster shows up under each site it touches. */}
      <SelectInput
        aria-label="Filter by site"
        placeholder="Site"
        value={value.siteId}
        onChange={(k) => update({ siteId: k == null ? null : String(k) })}
        isClearable
        className="basis-full sm:basis-auto sm:w-[140px] sm:shrink-0"
        isDisabled={sortedSites.length === 0}
        startContent={
          <Filter size={14} className="text-default-400 shrink-0" />
        }
      >
        {sortedSites.map((s) => (
          <SelectItem key={s.id} id={s.id} textValue={s.name}>
            {s.name}
          </SelectItem>
        ))}
      </SelectInput>

      {/* Membership */}
      <SelectInput
        aria-label="Filter by membership"
        placeholder="Membership"
        value={value.membership === "all" ? null : value.membership}
        onChange={(k) =>
          update({
            membership: k == null ? "all" : (String(k) as "with-members" | "empty"),
          })
        }
        isClearable
        className="basis-full sm:basis-auto sm:w-[170px] sm:shrink-0"
        startContent={
          <Boxes size={14} className="text-default-400 shrink-0" />
        }
      >
        <SelectItem id="with-members" textValue="With members">
          With members
        </SelectItem>
        <SelectItem id="empty" textValue="Empty">
          Empty
        </SelectItem>
      </SelectInput>

      {/* Host filter */}
      <SelectInput
        aria-label="Filter by host membership"
        placeholder="Contains host"
        value={value.hostsContains}
        onChange={(k) => update({ hostsContains: k == null ? null : String(k) })}
        isClearable
        className="basis-full sm:basis-auto sm:w-[200px] sm:shrink-0"
        isDisabled={sortedHosts.length === 0}
        startContent={
          <Server size={14} className="text-default-400 shrink-0" />
        }
      >
        {sortedHosts.map((h) => (
          <SelectItem key={h.id} id={h.id} textValue={h.hostname}>
            {h.hostname}
          </SelectItem>
        ))}
      </SelectInput>

      {/* Clear */}
      {isFiltered && (
        <Button
          type="button"
          variant="ghost"
          size="md"
          isIconOnly
          className="!rounded-medium text-default-400 hover:text-foreground h-10 w-10 min-w-10 shrink-0"
          onPress={() => onChange(emptyClustersFilters)}
          aria-label="Clear filters"
        >
          <X size={16} />
        </Button>
      )}
    </div>
  );
}
