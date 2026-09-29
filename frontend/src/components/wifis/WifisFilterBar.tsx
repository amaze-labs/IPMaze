import { useMemo } from "react";
import {
  Filter,
  Network as NetworkIcon,
  Search,
  Shield,
  Wifi,
  X,
} from "lucide-react";

import { Site, WIFI_BANDS, WIFI_SECURITY } from "@/api/schemas";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem, TextInput } from "@/components/ui/fields";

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
      <TextInput
        aria-label="Search Wi-Fi networks"
        placeholder="Search SSID, description…"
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

      {/* Site — same slot and glyph as the other filter bars. An SSID
          matches when a network mapped to it, or an AP broadcasting it,
          sits in the site; one broadcast at several sites shows under
          each of them. */}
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

      {/* Band */}
      <SelectInput
        aria-label="Filter by band"
        placeholder="Band"
        value={value.band}
        onChange={(k) => update({ band: k == null ? null : String(k) })}
        isClearable
        className="basis-full sm:basis-auto sm:w-[140px] sm:shrink-0"
        startContent={
          <Wifi size={14} className="text-default-400 shrink-0" />
        }
      >
        {WIFI_BANDS.map((b) => (
          <SelectItem key={b} id={b} textValue={b}>
            {b}
          </SelectItem>
        ))}
      </SelectInput>

      {/* Security */}
      <SelectInput
        aria-label="Filter by security"
        placeholder="Security"
        value={value.security}
        onChange={(k) => update({ security: k == null ? null : String(k) })}
        isClearable
        className="basis-[calc(50%-0.25rem)] sm:basis-auto sm:w-[140px] sm:shrink-0"
        startContent={
          <Shield size={14} className="text-default-400 shrink-0" />
        }
      >
        {WIFI_SECURITY.map((s) => (
          <SelectItem key={s} id={s} textValue={s}>
            {s}
          </SelectItem>
        ))}
      </SelectInput>

      {/* Assigned */}
      <SelectInput
        aria-label="Filter by assignment"
        placeholder="Assigned"
        value={value.assigned === "all" ? null : value.assigned}
        onChange={(k) =>
          update({
            assigned: k == null ? "all" : (String(k) as "yes" | "no"),
          })
        }
        isClearable
        className="basis-[calc(50%-0.25rem)] sm:basis-auto sm:w-[160px] sm:shrink-0"
        startContent={
          <NetworkIcon size={14} className="text-default-400 shrink-0" />
        }
      >
        <SelectItem key="yes" id="yes" textValue="Assigned: yes">
          Assigned: yes
        </SelectItem>
        <SelectItem key="no" id="no" textValue="Assigned: no">
          Assigned: no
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
          onPress={() => onChange(emptyWifisFilters)}
          aria-label="Clear filters"
        >
          <X size={16} />
        </Button>
      )}
    </div>
  );
}
