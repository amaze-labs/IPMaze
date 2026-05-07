import { useMemo } from "react";
import { Button, Input, Select, SelectItem } from "@heroui/react";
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

export type HostType = "all" | "virtual" | "physical";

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
      <Input
        aria-label="Search hosts"
        placeholder="Search hostname, description, IP, interface…"
        value={value.search}
        onValueChange={(v) => update({ search: v })}
        startContent={<Search size={16} className="text-default-400" />}
        variant="bordered"
        radius="md"
        classNames={inputClassNames}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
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

      {/* Type */}
      <Select
        aria-label="Filter by type"
        placeholder="Type"
        selectedKeys={value.type === "all" ? [] : [value.type]}
        onSelectionChange={(keys) => {
          const k = Array.from(keys)[0];
          update({ type: k ? (String(k) as HostType) : "all" });
        }}
        disallowEmptySelection={false}
        variant="bordered"
        radius="md"
        classNames={selectClassNames}
        className="basis-[calc(50%-0.25rem)] sm:basis-auto sm:w-[130px] sm:shrink-0"
      >
        <SelectItem
          key="physical"
          textValue="Physical"
          startContent={<HardDrive size={12} />}
        >
          Physical
        </SelectItem>
        <SelectItem
          key="virtual"
          textValue="Virtual"
          startContent={<Cpu size={12} />}
        >
          Virtual
        </SelectItem>
      </Select>

      {/* Labels (multi) */}
      <Select
        aria-label="Filter by labels"
        placeholder="Labels"
        selectionMode="multiple"
        selectedKeys={new Set(value.labelIds)}
        onSelectionChange={(keys) => {
          update({
            labelIds: Array.from(keys).map((k) => String(k)),
          });
        }}
        variant="bordered"
        radius="md"
        classNames={selectClassNames}
        className="basis-[calc(50%-0.25rem)] sm:basis-auto sm:w-[150px] sm:shrink-0"
        isDisabled={sortedLabels.length === 0}
        startContent={
          <TagIcon size={14} className="text-default-400 shrink-0" />
        }
        renderValue={(items) => {
          if (items.length === 0) return null;
          if (items.length === 1) {
            const l = labels.find((x) => x.id === items[0].key);
            return (
              <span className="text-sm">
                {l?.name ?? items[0].textValue}
              </span>
            );
          }
          return <span className="text-sm">{items.length} labels</span>;
        }}
      >
        {sortedLabels.map((l) => (
          <SelectItem key={l.id} textValue={l.name}>
            {l.name}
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
          onPress={() => onChange(emptyHostsFilters)}
          aria-label="Clear filters"
        >
          <X size={16} />
        </Button>
      )}
    </div>
  );
}
