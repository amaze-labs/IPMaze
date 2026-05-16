import { useMemo } from "react";
import { Button, Input, Select, SelectItem } from "@heroui/react";
import { Boxes, Search, Server, X } from "lucide-react";

import { Host } from "@/api/schemas";

export interface ClustersFilters {
  search: string;
  membership: "all" | "with-members" | "empty";
  // Host id — when set, only clusters that contain this host pass.
  hostsContains: string | null;
}

export const emptyClustersFilters: ClustersFilters = {
  search: "",
  membership: "all",
  hostsContains: null,
};

interface ClustersFilterBarProps {
  value: ClustersFilters;
  onChange: (filters: ClustersFilters) => void;
  hosts: Host[];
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

export function ClustersFilterBar({
  value,
  onChange,
  hosts,
}: ClustersFilterBarProps) {
  const sortedHosts = useMemo(
    () =>
      [...hosts].sort((a, b) =>
        a.hostname.localeCompare(b.hostname, undefined, { sensitivity: "base" })
      ),
    [hosts]
  );

  const isFiltered =
    value.search.trim() !== "" ||
    value.membership !== "all" ||
    value.hostsContains !== null;

  const update = (patch: Partial<ClustersFilters>) =>
    onChange({ ...value, ...patch });

  return (
    <div className="mb-5 flex flex-wrap items-center gap-2">
      {/* Search */}
      <Input
        aria-label="Search clusters"
        placeholder="Search cluster name or description…"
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

      {/* Membership */}
      <Select
        aria-label="Filter by membership"
        placeholder="Membership"
        selectedKeys={value.membership === "all" ? [] : [value.membership]}
        onSelectionChange={(keys) => {
          const k = Array.from(keys)[0];
          update({
            membership: k
              ? (String(k) as "with-members" | "empty")
              : "all",
          });
        }}
        disallowEmptySelection={false}
        variant="bordered"
        radius="md"
        classNames={selectClassNames}
        className="basis-full sm:basis-auto sm:w-[170px] sm:shrink-0"
        startContent={
          <Boxes size={14} className="text-default-400 shrink-0" />
        }
      >
        <SelectItem key="with-members" textValue="With members">
          With members
        </SelectItem>
        <SelectItem key="empty" textValue="Empty">
          Empty
        </SelectItem>
      </Select>

      {/* Host filter */}
      <Select
        aria-label="Filter by host membership"
        placeholder="Contains host"
        selectedKeys={value.hostsContains ? [value.hostsContains] : []}
        onSelectionChange={(keys) => {
          const k = Array.from(keys)[0];
          update({ hostsContains: k ? String(k) : null });
        }}
        disallowEmptySelection={false}
        variant="bordered"
        radius="md"
        classNames={selectClassNames}
        className="basis-full sm:basis-auto sm:w-[200px] sm:shrink-0"
        isDisabled={sortedHosts.length === 0}
        startContent={
          <Server size={14} className="text-default-400 shrink-0" />
        }
      >
        {sortedHosts.map((h) => (
          <SelectItem key={h.id} textValue={h.hostname}>
            {h.hostname}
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
          onPress={() => onChange(emptyClustersFilters)}
          aria-label="Clear filters"
        >
          <X size={16} />
        </Button>
      )}
    </div>
  );
}
