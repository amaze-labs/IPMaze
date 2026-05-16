import { useMemo } from "react";
import { Button, Input, Select, SelectItem } from "@heroui/react";
import {
  Filter,
  ListChecks,
  Search,
  Tag as TagIcon,
  Wifi,
  X,
} from "lucide-react";

import { Network, Site, Wifi as WifiSchema } from "@/api/schemas";

export interface NetworksFilters {
  search: string;
  siteId: string | null;
  wifiId: string | null;
  // Kept as a string so the "all" implicit state is just `null`; the
  // predicate compares String(network.vlan) against it.
  vlan: string | null;
  withDhcp: "all" | "yes" | "no";
}

export const emptyNetworksFilters: NetworksFilters = {
  search: "",
  siteId: null,
  wifiId: null,
  vlan: null,
  withDhcp: "all",
};

interface NetworksFilterBarProps {
  value: NetworksFilters;
  onChange: (filters: NetworksFilters) => void;
  sites: Site[];
  wifis: WifiSchema[];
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

export function NetworksFilterBar({
  value,
  onChange,
  sites,
  wifis,
  networks,
}: NetworksFilterBarProps) {
  const sortedSites = useMemo(
    () =>
      [...sites].sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
      ),
    [sites]
  );
  const sortedWifis = useMemo(
    () =>
      [...wifis].sort((a, b) =>
        a.ssid.localeCompare(b.ssid, undefined, { sensitivity: "base" })
      ),
    [wifis]
  );
  const vlanOptions = useMemo(() => {
    const set = new Set<number>();
    for (const n of networks) {
      if (n.vlan != null) set.add(n.vlan);
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [networks]);

  const isFiltered =
    value.search.trim() !== "" ||
    value.siteId !== null ||
    value.wifiId !== null ||
    value.vlan !== null ||
    value.withDhcp !== "all";

  const update = (patch: Partial<NetworksFilters>) =>
    onChange({ ...value, ...patch });

  return (
    <div className="mb-5 flex flex-wrap items-center gap-2">
      {/* Search */}
      <Input
        aria-label="Search networks"
        placeholder="Search subnet, description, gateway, VLAN…"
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
          update({ siteId: k ? String(k) : null });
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

      {/* Wi-Fi */}
      <Select
        aria-label="Filter by Wi-Fi"
        placeholder="Wi-Fi"
        selectedKeys={value.wifiId ? [value.wifiId] : []}
        onSelectionChange={(keys) => {
          const k = Array.from(keys)[0];
          update({ wifiId: k ? String(k) : null });
        }}
        disallowEmptySelection={false}
        variant="bordered"
        radius="md"
        classNames={selectClassNames}
        className="basis-full sm:basis-auto sm:w-[160px] sm:shrink-0"
        isDisabled={sortedWifis.length === 0}
        startContent={
          <Wifi size={14} className="text-default-400 shrink-0" />
        }
      >
        {sortedWifis.map((w) => (
          <SelectItem key={w.id} textValue={w.ssid}>
            {w.ssid}
          </SelectItem>
        ))}
      </Select>

      {/* VLAN */}
      <Select
        aria-label="Filter by VLAN"
        placeholder="VLAN"
        selectedKeys={value.vlan ? [value.vlan] : []}
        onSelectionChange={(keys) => {
          const k = Array.from(keys)[0];
          update({ vlan: k ? String(k) : null });
        }}
        disallowEmptySelection={false}
        variant="bordered"
        radius="md"
        classNames={selectClassNames}
        className="basis-[calc(50%-0.25rem)] sm:basis-auto sm:w-[130px] sm:shrink-0"
        isDisabled={vlanOptions.length === 0}
        startContent={
          <TagIcon size={14} className="text-default-400 shrink-0" />
        }
      >
        {vlanOptions.map((v) => (
          <SelectItem key={String(v)} textValue={`VLAN ${v}`}>
            VLAN {v}
          </SelectItem>
        ))}
      </Select>

      {/* DHCP */}
      <Select
        aria-label="Filter by DHCP scope"
        placeholder="DHCP"
        selectedKeys={value.withDhcp === "all" ? [] : [value.withDhcp]}
        onSelectionChange={(keys) => {
          const k = Array.from(keys)[0];
          update({
            withDhcp: k ? (String(k) as "yes" | "no") : "all",
          });
        }}
        disallowEmptySelection={false}
        variant="bordered"
        radius="md"
        classNames={selectClassNames}
        className="basis-[calc(50%-0.25rem)] sm:basis-auto sm:w-[140px] sm:shrink-0"
        startContent={
          <ListChecks size={14} className="text-default-400 shrink-0" />
        }
      >
        <SelectItem key="yes" textValue="DHCP: yes">
          DHCP: yes
        </SelectItem>
        <SelectItem key="no" textValue="DHCP: no">
          DHCP: no
        </SelectItem>
      </Select>

      {/* Clear */}
      {isFiltered && (
        <Button
          type="button"
          variant="light"
          size="md"
          isIconOnly
          className="!rounded-medium text-default-400 hover:text-foreground h-10 w-10 min-w-10 shrink-0"
          onPress={() => onChange(emptyNetworksFilters)}
          aria-label="Clear filters"
        >
          <X size={16} />
        </Button>
      )}
    </div>
  );
}
