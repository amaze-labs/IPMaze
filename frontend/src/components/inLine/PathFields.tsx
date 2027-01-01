import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import { IN_LINE_OVERVIEW_KEY, listInLineOverview } from "@/api/endpoints/inLineDevices";
import type { InLineOverview, PathStep, PathStepInput } from "@/api/schemas";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { ReorderControls, moveItem, useDragReorder } from "@/components/common/Reorder";
import { InLineKindIcon, inLineKind, PathSteps } from "@/components/inLine/parts";
import { SelectInput, SelectItem, fieldLabel, fieldLabelSuffix } from "@/components/ui/fields";
import { freePositions, goesOn, pathReady } from "@/lib/inLine";
import { pathHidden } from "@/lib/pathSteps";

/** The devices a cable or a line at a site can pass through. A site not known
 *  (a host with no address yet) leaves every one. */
export function useInLineDevices(line: boolean, site: string | null, enabled = true) {
  const q = useQuery({ queryKey: IN_LINE_OVERVIEW_KEY, queryFn: listInLineOverview, enabled });
  const all = q.data ?? [];
  return { all, offered: all.filter((d) => goesOn(d.kind, line) && (!site || d.site_id === site)) };
}

/** Whether a path can be saved: each position picked where there are several. */
export function usePathReady(path: PathStepInput[]) {
  const { data } = useQuery({ queryKey: IN_LINE_OVERVIEW_KEY, queryFn: listInLineOverview, enabled: path.length > 0 });
  return pathReady(path, data ?? []);
}

/**
 * "Passes through" (#749): what a cable or an Internet line goes through, in
 * order from the end the dialog was opened on. Nothing at all where the site
 * has no such device: a workspace without any looks as it always did.
 */
export function PathFields({
  value,
  onChange,
  recorded = [],
  line = false,
  site,
  from,
  required = false,
}: {
  value: PathStepInput[];
  onChange: (path: PathStepInput[]) => void;
  /** The path as it is stored: its own positions are free for it. */
  recorded?: PathStep[];
  line?: boolean;
  site: string | null;
  /** The name of the end it is read from. */
  from: string;
  /** The dialog is only about it, so "optional" says nothing. */
  required?: boolean;
}) {
  const { t } = useTranslation(["inLine", "common"]);
  const { all, offered } = useInLineDevices(line, site);
  const [adding, setAdding] = useState(false);
  const byId = new Map(all.map((d) => [d.id, d]));
  const move = (a: number, b: number) => onChange(moveItem(value, a, b));
  const { rowRef, handleProps, dragging } = useDragReorder(value.map((s) => s.device_id), move);

  if (pathHidden(recorded)) {
    return (
      <div>
        <span className={fieldLabel}>{t("path.through")}</span>
        <PathSteps path={recorded} />
        <p className="mt-1.5 pl-1 text-[11px] text-default-500">{t("path.hidden")}</p>
      </div>
    );
  }
  const left = offered.filter((d) => !value.some((s) => s.device_id === d.id) && freePositions(d, recorded).length > 0);
  if (!value.length && !offered.length && !required) return null;

  const add = (d: InLineOverview) => {
    // With several positions which one is the user's to say: the first free
    // one would record something nobody said.
    onChange([...value, { device_id: d.id, position: null }]);
    setAdding(false);
  };

  return (
    <div>
      <span className={fieldLabel}>
        {t("path.through")} {!required && <span className={fieldLabelSuffix}>{t("form.optional")}</span>}
      </span>
      {value.length > 0 && (
        <ol className="flex flex-col gap-2">
          {value.map((s, i) => {
            const d = byId.get(s.device_id);
            const name = d?.name ?? recorded.find((r) => r.device_id === s.device_id)?.name ?? "";
            return (
              <li
                key={s.device_id}
                ref={rowRef(s.device_id)}
                className={`flex min-h-11 min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-xl border px-3 py-1.5 ${dragging === s.device_id ? "border-primary" : "border-foreground/[0.1]"}`}
              >
                {value.length > 1 && <ReorderControls name={name} index={i} count={value.length} onMove={move} handle={handleProps(s.device_id)} />}
                {d && <InLineKindIcon kind={d.kind} />}
                <span className="min-w-0 truncate font-mono text-sm">{name}</span>
                {d && <span className="truncate text-xs text-default-400">{inLineKind(d.kind)}</span>}
                <span className="ml-auto flex items-center gap-1.5">
                  {d && d.positions > 1 && (
                    <>
                      <span className="text-xs text-default-500">{t("path.position")}</span>
                      <SelectInput
                        size="sm"
                        className="w-20"
                        aria-label={t("path.positionOf", { name })}
                        placeholder="—"
                        value={s.position == null ? null : String(s.position)}
                        onChange={(k) => k != null && onChange(value.map((x, n) => (n === i ? { ...x, position: Number(k) } : x)))}
                      >
                        {freePositions(d, recorded).map((n) => (
                          <SelectItem key={n} id={String(n)} textValue={String(n)} />
                        ))}
                      </SelectInput>
                    </>
                  )}
                  <button
                    type="button"
                    aria-label={t("path.remove", { name })}
                    onClick={() => onChange(value.filter((_, n) => n !== i))}
                    className="flex size-7 items-center justify-center rounded-full text-default-400 hover:bg-foreground/[0.06] hover:text-foreground"
                  >
                    <X size={13} />
                  </button>
                </span>
              </li>
            );
          })}
        </ol>
      )}
      {adding ? (
        <div className={value.length ? "mt-2" : undefined}>
          <EntityAutocomplete<InLineOverview>
            ariaLabel={t("path.pick")}
            items={left}
            value={null}
            onChange={(id) => {
              const d = id && byId.get(id);
              if (d) add(d);
            }}
            getKey={(d) => d.id}
            searchText={(d) => `${d.name} ${inLineKind(d.kind)} ${d.model ?? ""}`}
            getLabel={(d) => d.name}
            sortBy={(a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })}
            getTitle={(d) => <span className="font-mono">{d.name}</span>}
            getDescription={(d) => [inLineKind(d.kind), d.positions > 1 && t("path.free", { count: d.positions - d.used.length })].filter(Boolean).join(" · ")}
            placeholder={t("path.pick")}
            emptyPlaceholder={t("path.noneLeft")}
          />
        </div>
      ) : (
        left.length > 0 && (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className={`flex items-center gap-1.5 pl-1 text-[13px] font-medium text-link hover:underline ${value.length ? "mt-2" : ""}`}
          >
            <Plus size={13} aria-hidden />
            {t(line ? "path.addLine" : "path.addCable")}
          </button>
        )
      )}
      {!value.length && !left.length && <p className="pl-1 text-xs text-default-500">{t("path.noneLeft")}</p>}
      {value.length > 0 && (
        <p className="mt-2 pl-1 text-[11px] text-default-500">
          <Trans t={t} i18nKey={line ? "path.orderLine" : "path.orderCable"} values={{ from }} components={{ mono: <span className="font-mono" /> }} />
        </p>
      )}
    </div>
  );
}
