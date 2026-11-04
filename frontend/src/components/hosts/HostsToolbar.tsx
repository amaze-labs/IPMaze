/**
 * The hosts list's toolbar (spec §3.2): Tree | Flat | Split, Expand / Collapse all (tree) or Group by + phone sort
 * (flat), density at the far right; then the site scope and the kind / label /
 * integration-owned pills — the last only when some host is mirrored by an
 * integration (`withMirrored`, #190). No search of its own (#206): the
 * global search finds a host. Stateless: the page owns every value.
 *
 * Both rows keep their shape in every view (#261): only what follows the view
 * switch changes, so switching never moves the pills. The site picker stays
 * in Split, where it is the same `?site=` its navigator writes.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDownUp, ChevronsDownUp, ChevronsUpDown, Cpu, HardDrive, ListTree, MapPin, PanelLeft, RefreshCw, Rows3, Rows4, Table2 } from "lucide-react";

import type { HostKind, Ref, Site } from "@/api/schemas";
import { Segmented } from "@/components/common/Segmented";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem } from "@/components/ui/fields";
import type { GroupBy } from "@/lib/hostTree";
import { labelColor } from "@/lib/labelColor";
import { locale } from "@/i18n";
import { cn } from "@/lib/utils";
import { Pill } from "@/components/common/Pill";
import { eyebrow } from "@/components/common/Section";
import type { HostSort, HostSortKey } from "./flat/HostFlatTable";
import type { HostsFilters } from "./useHostsFilters";
import { useMoreToTheRight } from "@/lib/useMoreToTheRight";

export type HostsView = "tree" | "flat" | "split";
export type HostsDensity = "comfortable" | "compact";

export interface HostsToolbarProps {
  filters: HostsFilters;
  onPatch: (p: Partial<HostsFilters>) => void;
  /** Labels carried by at least one host, by name. */
  labels: Ref[];
  /** Some host (any, not just the scoped ones) has `external_source`:
   *  offers the integration-owned pill. */
  withMirrored: boolean;
  sites: Site[];
  view: HostsView;
  onViewChange: (v: HostsView) => void;
  density: HostsDensity;
  onDensityChange: (d: HostsDensity) => void;
  onExpandAll: () => void;
  onCollapseAll: () => void;
  groupBy: GroupBy;
  onGroupByChange: (g: GroupBy) => void;
  sort: HostSort;
  onSortChange: (s: HostSort) => void;
}


/** The picker's "every site" item: never a real site id (those are UUIDs). */
const ALL_SITES = "__all__";


export function HostsToolbar(p: HostsToolbarProps) {
  const { t } = useTranslation(["hosts", "common"]);
  const GROUP_OPTIONS: { id: GroupBy; label: string }[] = [
    { id: "none", label: t("common:states.none") },
    { id: "site", label: t("common:fields.site") },
    { id: "cluster", label: t("common:fields.cluster") },
    { id: "node", label: t("toolbar.groupNode") },
  ];
  const SORT_OPTIONS: { id: HostSortKey; label: string }[] = [
    { id: "hostname", label: t("flat.col.hostname") },
    { id: "site", label: t("common:fields.site") },
    { id: "cluster", label: t("common:fields.cluster") },
    { id: "ip", label: "IP" },
    { id: "mac", label: t("common:fields.mac") },
    { id: "updated", label: t("treeView.head.updated") },
  ];
  const [pillsHost, setPillsHost] = useState<HTMLDivElement | null>(null);
  const morePills = useMoreToTheRight(pillsHost);
  const { filters, onPatch } = p;
  const toggleLabel = (id: string) =>
    onPatch({ labelIds: filters.labelIds.includes(id) ? filters.labelIds.filter((x) => x !== id) : [...filters.labelIds, id] });
  const toggleKind = (k: HostKind) => onPatch({ kind: filters.kind === k ? null : k });
  const sortedSites = [...p.sites].sort((a, b) => a.name.localeCompare(b.name, locale(), { sensitivity: "base" }));
  const nextDensity = p.density === "compact" ? "comfortable" : "compact";

  return (
    <div className="mb-4 flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          label={t("toolbar.view")}
          value={p.view}
          onChange={p.onViewChange}
          options={[
            { id: "tree", label: t("toolbar.tree"), icon: <ListTree size={14} aria-hidden /> },
            { id: "flat", label: t("toolbar.flat"), icon: <Table2 size={14} aria-hidden /> },
            { id: "split", label: t("toolbar.split"), icon: <PanelLeft size={14} aria-hidden /> },
          ]}
        />
        {p.view === "split" ? null : p.view === "tree" ? (
          <>
            <Button variant="ghost" size="sm" startContent={<ChevronsUpDown size={14} />} onPress={p.onExpandAll} aria-label={t("toolbar.expandAll")}>
              <span className="max-sm:hidden">{t("toolbar.expandAll")}</span>
            </Button>
            <Button variant="ghost" size="sm" startContent={<ChevronsDownUp size={14} />} onPress={p.onCollapseAll} aria-label={t("toolbar.collapseAll")}>
              <span className="max-sm:hidden">{t("toolbar.collapseAll")}</span>
            </Button>
          </>
        ) : (
          <>
            <span className={cn("shrink-0 max-lg:hidden", eyebrow)}>{t("toolbar.groupBy")}</span>
            <Segmented label={t("toolbar.groupBy")} value={p.groupBy} onChange={p.onGroupByChange} options={GROUP_OPTIONS} className="max-md:hidden" />
            <SelectInput
              aria-label={t("toolbar.groupBy")}
              size="sm"
              value={p.groupBy}
              onChange={(k) => k != null && p.onGroupByChange(String(k) as GroupBy)}
              startContent={<Rows3 size={13} className="text-default-400" />}
              className="w-[150px] md:hidden"
            >
              {GROUP_OPTIONS.map((o) => (
                <SelectItem key={o.id} id={o.id} textValue={o.id === "none" ? t("toolbar.noGrouping") : o.label}>
                  {o.id === "none" ? t("toolbar.noGrouping") : o.label}
                </SelectItem>
              ))}
            </SelectInput>
            {/* The table's column headers sort on desktop; phones have cards. */}
            <SelectInput
              aria-label={t("toolbar.sortHosts")}
              size="sm"
              value={p.sort.key}
              onChange={(k) => {
                if (k == null) return;
                const key = String(k) as HostSortKey;
                p.onSortChange({ key, dir: key === "updated" ? "desc" : "asc" });
              }}
              startContent={<ArrowDownUp size={13} className="text-default-400" />}
              className="w-[130px] md:hidden"
            >
              {SORT_OPTIONS.map((o) => (
                <SelectItem key={o.id} id={o.id} textValue={o.label}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectInput>
          </>
        )}
        <Button
          variant="outline"
          size="sm"
          isIconOnly
          // Compact rows show one address and +N; comfortable rows every
          // address (#189).
          aria-label={t("toolbar.compactRows")}
          aria-pressed={p.density === "compact"}
          onPress={() => p.onDensityChange(nextDensity)}
          className={cn("ml-auto", p.density === "compact" && "border-primary/60 bg-primary/10")}
        >
          {p.density === "compact" ? <Rows4 size={15} /> : <Rows3 size={15} />}
        </Button>
      </div>


      <div className="flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center">
        {/* The ?site= scope, visible and clearable; "All sites" is an item
            too, so clearing works from a phone. */}
        <SelectInput
          aria-label={t("toolbar.filterBySite")}
          size="sm"
          placeholder={t("toolbar.allSites")}
          value={filters.siteId}
          onChange={(k) => p.onPatch({ siteId: k == null || k === ALL_SITES ? null : String(k) })}
          isClearable
          isDisabled={p.sites.length === 0}
          startContent={<MapPin size={13} className="text-default-400" />}
          className="w-full md:w-52 md:shrink-0"
        >
          {[
            <SelectItem key={ALL_SITES} id={ALL_SITES} textValue={t("toolbar.allSites")}>
              {t("toolbar.allSites")}
            </SelectItem>,
            ...sortedSites.map((s) => (
              <SelectItem key={s.id} id={s.id} textValue={s.name}>
                {s.name}
              </SelectItem>
            )),
          ]}
        </SelectInput>
        {/* On a phone the pills scroll sideways: fade the right edge while
            there are more (#328). */}
        <div
          ref={setPillsHost}
          className={cn(
            "-mx-4 min-w-0 md:mx-0 md:flex-1",
            morePills && "max-md:[mask-image:linear-gradient(to_right,black_calc(100%_-_40px),transparent)]"
          )}
        >
        <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto px-4 pb-0.5 md:flex-wrap md:overflow-visible md:px-0 md:pb-0">
          <span className={`shrink-0 ${eyebrow}`}>{t("toolbar.kind")}</span>
          <Pill on={filters.kind === "physical"} onToggle={() => toggleKind("physical")}>
            <HardDrive size={13} aria-hidden /> {t("bits.kind.physical")}
          </Pill>
          <Pill on={filters.kind === "virtual"} onToggle={() => toggleKind("virtual")}>
            <Cpu size={13} className="text-secondary" aria-hidden /> {t("bits.kind.virtual")}
          </Pill>
          {p.labels.length > 0 && <span className={cn("ml-2 shrink-0", eyebrow)}>{t("common:entities.labels")}</span>}
          {p.labels.map((l) => (
            <Pill key={l.id} on={filters.labelIds.includes(l.id)} onToggle={() => toggleLabel(l.id)}>
              <span aria-hidden className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: labelColor(l.id).color }} />
              {l.name}
            </Pill>
          ))}
          {p.withMirrored && (
            <>
              <span className="ml-2" />
              <Pill on={filters.mirrored} onToggle={() => onPatch({ mirrored: !filters.mirrored })}>
                <RefreshCw size={12} className="text-secondary" aria-hidden /> {t("toolbar.integrationOwned")}
              </Pill>
            </>
          )}
        </div>
        </div>
      </div>
    </div>
  );
}
