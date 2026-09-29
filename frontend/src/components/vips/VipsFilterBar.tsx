import { useMemo } from "react";
import {
  Boxes,
  Filter,
  Network as NetworkIcon,
  Search,
  X,
} from "lucide-react";

import { Cluster, Network, Site } from "@/api/schemas";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem, TextInput } from "@/components/ui/fields";

export interface VipsFilters {
  search: string;
  siteId: string | null;
  networkId: string | null;
  clusterId: string | null;
}

export const emptyVipsFilters: VipsFilters = {
  search: "",
  siteId: null,
  networkId: null,
  clusterId: null,
};

interface VipsFilterBarProps {
  value: VipsFilters;
  onChange: (filters: VipsFilters) => void;
  sites: Site[];
  networks: Network[];
  clusters: Cluster[];
}

export function VipsFilterBar({
  value,
  onChange,
  sites,
  networks,
  clusters,
}: VipsFilterBarProps) {
  const sortedSites = useMemo(
    () =>
      [...sites].sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
      ),
    [sites]
  );
  const visibleNetworks = useMemo(() => {
    const list = value.siteId
      ? networks.filter((n) => n.site_id === value.siteId)
      : networks;
    return [...list].sort((a, b) =>
      a.subnet.localeCompare(b.subnet, undefined, { numeric: true })
    );
  }, [networks, value.siteId]);
  const sortedClusters = useMemo(
    () =>
      [...clusters].sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
      ),
    [clusters]
  );

  const isFiltered =
    value.search.trim() !== "" ||
    value.siteId !== null ||
    value.networkId !== null ||
    value.clusterId !== null;

  const update = (patch: Partial<VipsFilters>) =>
    onChange({ ...value, ...patch });

  const handleSiteChange = (newSiteId: string | null) => {
    // Same cascade as HostsFilterBar: when the site changes, drop a
    // networkId that no longer lives in it.
    if (value.networkId) {
      const net = networks.find((n) => n.id === value.networkId);
      const stillValid =
        !newSiteId || (net && net.site_id === newSiteId) || !net;
      onChange({
        ...value,
        siteId: newSiteId,
        networkId: stillValid ? value.networkId : null,
      });
      return;
    }
    update({ siteId: newSiteId });
  };

  return (
    <div className="mb-5 flex flex-wrap items-center gap-2">
      {/* Search */}
      <TextInput
        aria-label="Search VIPs"
        placeholder="Search hostname, IP, description, MAC…"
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

      {/* Site */}
      <SelectInput
        aria-label="Filter by site"
        placeholder="Site"
        value={value.siteId}
        onChange={(k) => handleSiteChange(k == null ? null : String(k))}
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

      {/* Network */}
      <SelectInput
        aria-label="Filter by network"
        placeholder="Network"
        value={value.networkId}
        onChange={(k) => update({ networkId: k == null ? null : String(k) })}
        isClearable
        className="basis-full sm:basis-auto sm:w-[170px] sm:shrink-0"
        isDisabled={visibleNetworks.length === 0}
        startContent={
          <NetworkIcon size={14} className="text-default-400 shrink-0" />
        }
      >
        {visibleNetworks.map((n) => (
          <SelectItem
            key={n.id}
            id={n.id}
            textValue={n.subnet}
            description={n.vlan ? `VLAN ${n.vlan}` : n.description ?? undefined}
          >
            <span className="font-mono">{n.subnet}</span>
          </SelectItem>
        ))}
      </SelectInput>

      {/* Cluster */}
      <SelectInput
        aria-label="Filter by cluster"
        placeholder="Cluster"
        value={value.clusterId}
        onChange={(k) => update({ clusterId: k == null ? null : String(k) })}
        isClearable
        className="basis-full sm:basis-auto sm:w-[160px] sm:shrink-0"
        isDisabled={sortedClusters.length === 0}
        startContent={
          <Boxes size={14} className="text-default-400 shrink-0" />
        }
      >
        {sortedClusters.map((c) => (
          <SelectItem key={c.id} id={c.id} textValue={c.name}>
            {c.name}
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
          onPress={() => onChange(emptyVipsFilters)}
          aria-label="Clear filters"
        >
          <X size={16} />
        </Button>
      )}
    </div>
  );
}
