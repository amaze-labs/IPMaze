import { useMemo } from "react";
import {
  Filter,
  Network as NetworkIcon,
  Router,
  Search,
  Wifi as WifiIcon,
  X,
} from "lucide-react";

import { ApplianceKind, Site } from "@/api/schemas";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem, TextInput } from "@/components/ui/fields";

export type ApplianceTypeFilter = "all" | ApplianceKind;

export interface AppliancesFilters {
  search: string;
  siteId: string | null;
  kind: ApplianceTypeFilter;
}

export const emptyAppliancesFilters: AppliancesFilters = {
  search: "",
  siteId: null,
  kind: "all",
};

interface AppliancesFilterBarProps {
  value: AppliancesFilters;
  onChange: (filters: AppliancesFilters) => void;
  sites: Site[];
}

export function AppliancesFilterBar({
  value,
  onChange,
  sites,
}: AppliancesFilterBarProps) {
  const sortedSites = useMemo(
    () =>
      [...sites].sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
      ),
    [sites]
  );

  const isFiltered =
    value.search.trim() !== "" ||
    value.siteId !== null ||
    value.kind !== "all";

  const update = (patch: Partial<AppliancesFilters>) =>
    onChange({ ...value, ...patch });

  return (
    <div className="mb-5 flex flex-wrap items-center gap-2">
      {/* Search */}
      <TextInput
        aria-label="Search appliances"
        placeholder="Search name, model, management IP…"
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
        className="basis-full sm:basis-auto sm:w-[150px] sm:shrink-0"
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

      {/* Type */}
      <SelectInput
        aria-label="Filter by type"
        placeholder="Type"
        value={value.kind === "all" ? null : value.kind}
        onChange={(k) =>
          update({ kind: k == null ? "all" : (String(k) as ApplianceTypeFilter) })
        }
        isClearable
        className="basis-[calc(50%-0.25rem)] sm:basis-auto sm:w-[140px] sm:shrink-0"
      >
        <SelectItem
          id="router"
          textValue="Router"
          startContent={<Router size={12} />}
        >
          Router
        </SelectItem>
        <SelectItem
          id="switch"
          textValue="Switch"
          startContent={<NetworkIcon size={12} />}
        >
          Switch
        </SelectItem>
        <SelectItem
          id="ap"
          textValue="Access point"
          startContent={<WifiIcon size={12} />}
        >
          Access point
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
          onPress={() => onChange(emptyAppliancesFilters)}
          aria-label="Clear filters"
        >
          <X size={16} />
        </Button>
      )}
    </div>
  );
}
