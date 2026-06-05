import { useMemo } from "react";
import { Button, Input, Select, SelectItem } from "@heroui/react";
import {
  Filter,
  Network as NetworkIcon,
  Router,
  Search,
  Wifi as WifiIcon,
  X,
} from "lucide-react";

import { ApplianceKind, Site } from "@/api/schemas";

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
      <Input
        aria-label="Search appliances"
        placeholder="Search name, model, management IP…"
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
        className="basis-full sm:basis-auto sm:w-[150px] sm:shrink-0"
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

      {/* Type */}
      <Select
        aria-label="Filter by type"
        placeholder="Type"
        selectedKeys={value.kind === "all" ? [] : [value.kind]}
        onSelectionChange={(keys) => {
          const k = Array.from(keys)[0];
          update({ kind: k ? (String(k) as ApplianceTypeFilter) : "all" });
        }}
        disallowEmptySelection={false}
        variant="bordered"
        radius="md"
        classNames={selectClassNames}
        className="basis-[calc(50%-0.25rem)] sm:basis-auto sm:w-[140px] sm:shrink-0"
      >
        <SelectItem
          key="router"
          textValue="Router"
          startContent={<Router size={12} />}
        >
          Router
        </SelectItem>
        <SelectItem
          key="switch"
          textValue="Switch"
          startContent={<NetworkIcon size={12} />}
        >
          Switch
        </SelectItem>
        <SelectItem
          key="ap"
          textValue="Access point"
          startContent={<WifiIcon size={12} />}
        >
          Access point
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
          onPress={() => onChange(emptyAppliancesFilters)}
          aria-label="Clear filters"
        >
          <X size={16} />
        </Button>
      )}
    </div>
  );
}
