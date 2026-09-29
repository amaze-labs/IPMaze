import { useMemo } from "react";
import {
  Filter,
  ListChecks,
  Search,
  Tag as TagIcon,
  Wifi,
  X,
} from "lucide-react";

import { Network, Site, Wifi as WifiSchema } from "@/api/schemas";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem, TextInput } from "@/components/ui/fields";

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
      <TextInput
        aria-label="Search networks"
        placeholder="Search subnet, description, gateway, VLAN…"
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

      {/* Wi-Fi */}
      <SelectInput
        aria-label="Filter by Wi-Fi"
        placeholder="Wi-Fi"
        value={value.wifiId}
        onChange={(k) => update({ wifiId: k == null ? null : String(k) })}
        isClearable
        className="basis-full sm:basis-auto sm:w-[160px] sm:shrink-0"
        isDisabled={sortedWifis.length === 0}
        startContent={
          <Wifi size={14} className="text-default-400 shrink-0" />
        }
      >
        {sortedWifis.map((w) => (
          <SelectItem key={w.id} id={w.id} textValue={w.ssid}>
            {w.ssid}
          </SelectItem>
        ))}
      </SelectInput>

      {/* VLAN */}
      <SelectInput
        aria-label="Filter by VLAN"
        placeholder="VLAN"
        value={value.vlan}
        onChange={(k) => update({ vlan: k == null ? null : String(k) })}
        isClearable
        className="basis-[calc(50%-0.25rem)] sm:basis-auto sm:w-[130px] sm:shrink-0"
        isDisabled={vlanOptions.length === 0}
        startContent={
          <TagIcon size={14} className="text-default-400 shrink-0" />
        }
      >
        {vlanOptions.map((v) => (
          <SelectItem key={String(v)} id={String(v)} textValue={`VLAN ${v}`}>
            VLAN {v}
          </SelectItem>
        ))}
      </SelectInput>

      {/* DHCP */}
      <SelectInput
        aria-label="Filter by DHCP scope"
        placeholder="DHCP"
        value={value.withDhcp === "all" ? null : value.withDhcp}
        onChange={(k) =>
          update({
            withDhcp: k == null ? "all" : (String(k) as "yes" | "no"),
          })
        }
        isClearable
        className="basis-[calc(50%-0.25rem)] sm:basis-auto sm:w-[140px] sm:shrink-0"
        startContent={
          <ListChecks size={14} className="text-default-400 shrink-0" />
        }
      >
        <SelectItem key="yes" id="yes" textValue="DHCP: yes">
          DHCP: yes
        </SelectItem>
        <SelectItem key="no" id="no" textValue="DHCP: no">
          DHCP: no
        </SelectItem>
      </SelectInput>

      {/* Clear */}
      {isFiltered && (
        <Button
          type="button"
          variant="ghost"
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
