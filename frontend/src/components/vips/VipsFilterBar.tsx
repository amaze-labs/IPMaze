import { useMemo } from "react";
import { Button, Input, Select, SelectItem } from "@heroui/react";
import {
  Boxes,
  Filter,
  Network as NetworkIcon,
  Search,
  X,
} from "lucide-react";

import { Cluster, Network, Site } from "@/api/schemas";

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

const inputClassNames = {
  inputWrapper:
    "bg-foreground/[0.03] border-foreground/[0.08] data-[hover=true]:border-foreground/[0.15] group-data-[focus=true]:border-primary/70 group-data-[focus=true]:bg-foreground/[0.05] data-[focus-visible=true]:!ring-0 data-[focus-visible=true]:!ring-offset-0 shadow-none h-10",
  input: "text-sm placeholder:text-default-500",
};

const selectClassNames = {
  trigger:
    "bg-foreground/[0.03] border border-foreground/[0.08] data-[hover=true]:border-foreground/[0.15] data-[focus=true]:border-primary/70 data-[focus=true]:bg-foreground/[0.05] data-[focus-visible=true]:!ring-0 data-[focus-visible=true]:!ring-offset-0 shadow-none min-h-10 h-10",
  popoverContent:
    "bg-content1/95 border border-foreground/[0.08] backdrop-blur-xl",
  value: "text-sm",
};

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
      <Input
        aria-label="Search VIPs"
        placeholder="Search hostname, IP, description, MAC…"
        value={value.search}
        onValueChange={(v) => update({ search: v })}
        startContent={<Search size={16} className="text-default-400" />}
        variant="bordered"
        radius="md"
        classNames={inputClassNames}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck="false"
        isClearable
        onClear={() => update({ search: "" })}
        className="basis-full sm:basis-0 sm:flex-1 sm:min-w-[220px]"
      />

      {/* Site */}
      <Select
        aria-label="Filter by site"
        placeholder="Site"
        selectedKeys={value.siteId ? [value.siteId] : []}
        onSelectionChange={(keys) => {
          const k = Array.from(keys)[0];
          handleSiteChange(k ? String(k) : null);
        }}
        disallowEmptySelection={false}
        variant="bordered"
        radius="md"
        classNames={selectClassNames}
        className="basis-full sm:basis-auto sm:w-[140px] sm:shrink-0"
        isDisabled={sortedSites.length === 0}
        startContent={
          <Filter size={14} className="text-default-400 shrink-0" />
        }
      >
        {sortedSites.map((s) => (
          <SelectItem key={s.id} textValue={s.name}>
            {s.name}
          </SelectItem>
        ))}
      </Select>

      {/* Network */}
      <Select
        aria-label="Filter by network"
        placeholder="Network"
        selectedKeys={value.networkId ? [value.networkId] : []}
        onSelectionChange={(keys) => {
          const k = Array.from(keys)[0];
          update({ networkId: k ? String(k) : null });
        }}
        disallowEmptySelection={false}
        variant="bordered"
        radius="md"
        classNames={selectClassNames}
        className="basis-full sm:basis-auto sm:w-[170px] sm:shrink-0"
        isDisabled={visibleNetworks.length === 0}
        startContent={
          <NetworkIcon size={14} className="text-default-400 shrink-0" />
        }
      >
        {visibleNetworks.map((n) => (
          <SelectItem
            key={n.id}
            textValue={n.subnet}
            description={n.vlan ? `VLAN ${n.vlan}` : n.description ?? undefined}
          >
            <span className="font-mono">{n.subnet}</span>
          </SelectItem>
        ))}
      </Select>

      {/* Cluster */}
      <Select
        aria-label="Filter by cluster"
        placeholder="Cluster"
        selectedKeys={value.clusterId ? [value.clusterId] : []}
        onSelectionChange={(keys) => {
          const k = Array.from(keys)[0];
          update({ clusterId: k ? String(k) : null });
        }}
        disallowEmptySelection={false}
        variant="bordered"
        radius="md"
        classNames={selectClassNames}
        className="basis-full sm:basis-auto sm:w-[160px] sm:shrink-0"
        isDisabled={sortedClusters.length === 0}
        startContent={
          <Boxes size={14} className="text-default-400 shrink-0" />
        }
      >
        {sortedClusters.map((c) => (
          <SelectItem key={c.id} textValue={c.name}>
            {c.name}
          </SelectItem>
        ))}
      </Select>

      {/* Clear */}
      {isFiltered && (
        <Button
          type="button"
          variant="light"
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
