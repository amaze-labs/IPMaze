import { useMemo } from "react";
import {
  Cpu,
  Filter,
  HardDrive,
  Network as NetworkIcon,
  Search,
  Tag as TagIcon,
  X,
} from "lucide-react";

import { Label, Network, Site } from "@/api/schemas";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem, TextInput } from "@/components/ui/fields";

export type HostType = "all" | "physical" | "virtual";

export interface HostsFilters {
  search: string;
  type: HostType;
  labelIds: string[];
  siteId: string | null;
  networkId: string | null;
}

export const emptyHostsFilters: HostsFilters = {
  search: "",
  type: "all",
  labelIds: [],
  siteId: null,
  networkId: null,
};

interface HostsFilterBarProps {
  value: HostsFilters;
  onChange: (filters: HostsFilters) => void;
  labels: Label[];
  sites: Site[];
  networks: Network[];
}

export function HostsFilterBar({
  value,
  onChange,
  labels,
  sites,
  networks,
}: HostsFilterBarProps) {
  const sortedSites = useMemo(
    () =>
      [...sites].sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
      ),
    [sites]
  );
  const sortedLabels = useMemo(
    () =>
      [...labels].sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
      ),
    [labels]
  );
  const visibleNetworks = useMemo(() => {
    const list = value.siteId
      ? networks.filter((n) => n.site_id === value.siteId)
      : networks;
    return [...list].sort((a, b) =>
      a.subnet.localeCompare(b.subnet, undefined, { numeric: true })
    );
  }, [networks, value.siteId]);

  const isFiltered =
    value.search.trim() !== "" ||
    value.type !== "all" ||
    value.labelIds.length > 0 ||
    value.siteId !== null ||
    value.networkId !== null;

  const update = (patch: Partial<HostsFilters>) =>
    onChange({ ...value, ...patch });

  const handleSiteChange = (newSiteId: string | null) => {
    // If the chosen site doesn't contain the currently selected network, clear it.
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
        aria-label="Search hosts"
        placeholder="Search hostname, description, IP, interface…"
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

      {/* Type */}
      <SelectInput
        aria-label="Filter by type"
        placeholder="Type"
        value={value.type === "all" ? null : value.type}
        onChange={(k) => update({ type: k == null ? "all" : (String(k) as HostType) })}
        isClearable
        className="basis-[calc(50%-0.25rem)] sm:basis-auto sm:w-[130px] sm:shrink-0"
      >
        <SelectItem
          id="physical"
          textValue="Physical"
          startContent={<HardDrive size={12} />}
        >
          Physical
        </SelectItem>
        <SelectItem
          id="virtual"
          textValue="Virtual"
          startContent={<Cpu size={12} />}
        >
          Virtual
        </SelectItem>
      </SelectInput>

      {/* Labels (multi) */}
      <SelectInput
        aria-label="Filter by labels"
        placeholder="Labels"
        selectionMode="multiple"
        value={value.labelIds}
        onChange={(keys) => {
          update({
            labelIds: keys.map((k) => String(k)),
          });
        }}
        className="basis-[calc(50%-0.25rem)] sm:basis-auto sm:w-[150px] sm:shrink-0"
        isDisabled={sortedLabels.length === 0}
        startContent={
          <TagIcon size={14} className="text-default-400 shrink-0" />
        }
        renderValue={() => {
          const ids = value.labelIds;
          if (ids.length === 1) {
            const l = labels.find((x) => x.id === ids[0]);
            return <span className="text-sm">{l?.name ?? ids[0]}</span>;
          }
          return <span className="text-sm">{ids.length} labels</span>;
        }}
      >
        {sortedLabels.map((l) => (
          <SelectItem key={l.id} id={l.id} textValue={l.name}>
            {l.name}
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
          onPress={() => onChange(emptyHostsFilters)}
          aria-label="Clear filters"
        >
          <X size={16} />
        </Button>
      )}
    </div>
  );
}
