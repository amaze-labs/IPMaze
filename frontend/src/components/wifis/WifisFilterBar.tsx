import { useMemo } from "react";
import { Button, Input, Select, SelectItem } from "@heroui/react";
import {
  Filter,
  Network as NetworkIcon,
  Search,
  Shield,
  Wifi,
  X,
} from "lucide-react";

import { Site, WIFI_BANDS, WIFI_SECURITY } from "@/api/schemas";

export interface WifisFilters {
  search: string;
  band: string | null;
  security: string | null;
  // Whether at least one Network has this Wifi as its `wifi_id`.
  assigned: "all" | "yes" | "no";
  // Site id. A Wifi has no site of its own — it reaches one through the
  // networks mapped to it and through the APs broadcasting it, so the
  // page derives the set and this only holds the selection.
  siteId: string | null;
}

export const emptyWifisFilters: WifisFilters = {
  search: "",
  band: null,
  security: null,
  assigned: "all",
  siteId: null,
};

interface WifisFilterBarProps {
  value: WifisFilters;
  onChange: (filters: WifisFilters) => void;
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

export function WifisFilterBar({
  value,
  onChange,
  sites,
}: WifisFilterBarProps) {
  const sortedSites = useMemo(
    () =>
      [...sites].sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
      ),
    [sites]
  );

  const isFiltered =
    value.search.trim() !== "" ||
    value.band !== null ||
    value.security !== null ||
    value.assigned !== "all" ||
    value.siteId !== null;

  const update = (patch: Partial<WifisFilters>) =>
    onChange({ ...value, ...patch });

  return (
    <div className="mb-5 flex flex-wrap items-center gap-2">
      {/* Search */}
      <Input
        aria-label="Search Wi-Fi networks"
        placeholder="Search SSID, description…"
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

      {/* Site — same slot and glyph as the other filter bars. An SSID
          matches when a network mapped to it, or an AP broadcasting it,
          sits in the site; one broadcast at several sites shows under
          each of them. */}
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

      {/* Band */}
      <Select
        aria-label="Filter by band"
        placeholder="Band"
        selectedKeys={value.band ? [value.band] : []}
        onSelectionChange={(keys) => {
          const k = Array.from(keys)[0];
          update({ band: k ? String(k) : null });
        }}
        disallowEmptySelection={false}
        variant="bordered"
        radius="md"
        classNames={selectClassNames}
        className="basis-full sm:basis-auto sm:w-[140px] sm:shrink-0"
        startContent={
          <Wifi size={14} className="text-default-400 shrink-0" />
        }
      >
        {WIFI_BANDS.map((b) => (
          <SelectItem key={b} textValue={b}>
            {b}
          </SelectItem>
        ))}
      </Select>

      {/* Security */}
      <Select
        aria-label="Filter by security"
        placeholder="Security"
        selectedKeys={value.security ? [value.security] : []}
        onSelectionChange={(keys) => {
          const k = Array.from(keys)[0];
          update({ security: k ? String(k) : null });
        }}
        disallowEmptySelection={false}
        variant="bordered"
        radius="md"
        classNames={selectClassNames}
        className="basis-[calc(50%-0.25rem)] sm:basis-auto sm:w-[140px] sm:shrink-0"
        startContent={
          <Shield size={14} className="text-default-400 shrink-0" />
        }
      >
        {WIFI_SECURITY.map((s) => (
          <SelectItem key={s} textValue={s}>
            {s}
          </SelectItem>
        ))}
      </Select>

      {/* Assigned */}
      <Select
        aria-label="Filter by assignment"
        placeholder="Assigned"
        selectedKeys={value.assigned === "all" ? [] : [value.assigned]}
        onSelectionChange={(keys) => {
          const k = Array.from(keys)[0];
          update({
            assigned: k ? (String(k) as "yes" | "no") : "all",
          });
        }}
        disallowEmptySelection={false}
        variant="bordered"
        radius="md"
        classNames={selectClassNames}
        className="basis-[calc(50%-0.25rem)] sm:basis-auto sm:w-[160px] sm:shrink-0"
        startContent={
          <NetworkIcon size={14} className="text-default-400 shrink-0" />
        }
      >
        <SelectItem key="yes" textValue="Assigned: yes">
          Assigned: yes
        </SelectItem>
        <SelectItem key="no" textValue="Assigned: no">
          Assigned: no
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
          onPress={() => onChange(emptyWifisFilters)}
          aria-label="Clear filters"
        >
          <X size={16} />
        </Button>
      )}
    </div>
  );
}
