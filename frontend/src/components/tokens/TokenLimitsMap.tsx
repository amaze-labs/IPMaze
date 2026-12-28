import { Fragment, useState } from "react";
import { ChevronDown, Search } from "lucide-react";
import { useTranslation } from "react-i18next";

import { TOKEN_LIMIT_KINDS, type TokenLimitArea, type TokenLimitCatalogue, type TokenLimitKind } from "@/api/schemas";
import { tableHead } from "@/components/common/Section";
import { LevelSwitch, Square } from "@/components/tokens/levels";
import { SelectInput, SelectItem, TextInput, ToggleSwitch } from "@/components/ui/fields";
import {
  commonLevel,
  countShown,
  hasArea,
  levelOf,
  nextLevel,
  propertiesOf,
  setArea,
  setLevel,
  type Choice,
  type Property,
} from "@/lib/tokenLimits";
import { cn } from "@/lib/utils";

const cellButton =
  "rounded-lg transition-colors hover:bg-foreground/[0.06] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60 disabled:pointer-events-none disabled:opacity-40";

/** Advanced → Map (#688): areas by kinds of information, one square per
 *  property. A cell, a column or an area changes in one click; an area opens
 *  to its properties. On a phone, one area at a time. */
export function TokenLimitsMap({
  catalogue,
  choice,
  ceiling,
  onChange,
}: {
  catalogue: TokenLimitCatalogue;
  choice: Choice;
  ceiling: Choice;
  onChange: (choice: Choice) => void;
}) {
  const { t } = useTranslation("tokenLimits");
  const [open, setOpen] = useState<TokenLimitArea | null>(null);
  const [phoneArea, setPhoneArea] = useState<TokenLimitArea>("hosts");
  const [search, setSearch] = useState("");
  const all = propertiesOf(catalogue);
  const inArea = (area: TokenLimitArea) => all.filter((p) => p.area === area);

  const cycle = (props: Property[]) => {
    const level = nextLevel(choice, ceiling, props);
    const picked = new Set(props.map((p) => `${p.area}.${p.key}`));
    if (level) onChange(setLevel(catalogue, choice, ceiling, (p) => picked.has(`${p.area}.${p.key}`), level));
  };
  const levelName = (props: Property[]) => t(`levels.${commonLevel(choice, props) ?? "none"}`);

  const access = (area: TokenLimitArea) => (
    <ToggleSwitch
      size="sm"
      aria-label={t("map.accessTo", { area: t(`areas.${area}`) })}
      isSelected={hasArea(choice, area)}
      isDisabled={!hasArea(ceiling, area)}
      onValueChange={(on) => onChange(setArea(catalogue, choice, ceiling, area, on))}
    />
  );

  const list = (props: Property[], withArea = false) => (
    <ul className="grid gap-x-8 md:grid-cols-2">
      {props.map((p) => (
        <li key={`${p.area}.${p.key}`} className="flex min-w-0 items-center justify-between gap-3 py-1.5">
          <span className="min-w-0">
            <span className="block truncate font-mono text-xs">{withArea ? `${p.area}.${p.key}` : p.key}</span>
            <span className="block truncate text-[11px] text-default-500">{t(`kinds.${p.kind}.title`)}</span>
          </span>
          <LevelSwitch
            label={`${t(`areas.${p.area}`)}, ${p.key}`}
            props={[p]}
            choice={choice}
            ceiling={ceiling}
            onChange={(level) =>
              onChange(setLevel(catalogue, choice, ceiling, (q) => q.area === p.area && q.key === p.key, level))
            }
          />
        </li>
      ))}
    </ul>
  );

  const cell = (area: TokenLimitArea, kind: TokenLimitKind) => {
    const props = inArea(area).filter((p) => p.kind === kind);
    if (props.length === 0) return null;
    return (
      <button
        type="button"
        disabled={!hasArea(choice, area)}
        onClick={() => cycle(props)}
        title={props.map((p) => p.key).join(", ")}
        aria-label={t("map.cell", {
          area: t(`areas.${area}`),
          kind: t(`kinds.${kind}.title`),
          shown: countShown(choice, props),
          total: props.length,
        })}
        className={cn(cellButton, "flex min-h-8 w-full flex-wrap content-center gap-1 p-1.5")}
      >
        {props.map((p) => <Square key={p.key} level={levelOf(choice, p)} />)}
      </button>
    );
  };

  const wanted = search.trim().toLowerCase();
  const found = wanted ? all.filter((p) => `${p.area}.${p.key}`.toLowerCase().includes(wanted)) : [];

  return (
    <div className="space-y-4">
      <TextInput
        aria-label={t("map.search")}
        placeholder={t("map.search")}
        size="sm"
        value={search}
        onValueChange={setSearch}
        isClearable
        onClear={() => setSearch("")}
        startContent={<Search size={13} className="text-default-400" aria-hidden />}
      />
      {wanted ? (
        found.length > 0 ? list(found, true) : <p className="text-sm text-default-500">{t("map.noMatch")}</p>
      ) : (
        <>
          <div className="space-y-4 md:hidden">
            <div className="flex items-end justify-between gap-4">
              <SelectInput
                label={t("map.area")}
                className="flex-1"
                value={phoneArea}
                onChange={(k) => k != null && setPhoneArea(k as TokenLimitArea)}
              >
                {catalogue.areas.map((a) => (
                  <SelectItem key={a.key} id={a.key} textValue={t(`areas.${a.key}`)}>
                    {t(`areas.${a.key}`)}
                  </SelectItem>
                ))}
              </SelectInput>
              <div className="pb-2">{access(phoneArea)}</div>
            </div>
            {list(inArea(phoneArea))}
          </div>

          <div className="hidden space-y-3 md:block">
            <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-xs text-default-500">
              <p>{t("map.help")}</p>
              <p className="flex items-center gap-4">
                {(["show", "alias", "hide"] as const).map((level) => (
                  <span key={level} className="flex items-center gap-1.5"><Square level={level} />{t(`levels.${level}`)}</span>
                ))}
              </p>
            </div>
            <table className="w-full table-fixed border-collapse text-left">
              <thead>
                <tr className="align-bottom">
                  <th scope="col" className={cn(tableHead, "w-[17%] px-1.5 pb-2")}>{t("map.area")}</th>
                  {TOKEN_LIMIT_KINDS.map((kind) => {
                    const props = all.filter((p) => p.kind === kind);
                    return (
                      <th key={kind} scope="col" className="p-0 pb-1 align-bottom">
                        <button
                          type="button"
                          onClick={() => cycle(props)}
                          aria-label={t("map.change", { what: t(`kinds.${kind}.title`), level: levelName(props) })}
                          title={t(`kinds.${kind}.hint`)}
                          className={cn(cellButton, "w-full hyphens-auto break-words p-1.5 text-left text-[11px] font-medium leading-tight text-default-500 hover:text-foreground")}
                        >
                          {t(`kinds.${kind}.title`)}
                        </button>
                      </th>
                    );
                  })}
                  <th scope="col" className={cn(tableHead, "w-16 pb-2 text-right")}>{t("map.access")}</th>
                </tr>
              </thead>
              <tbody>
                {catalogue.areas.map(({ key: area }) => (
                  <Fragment key={area}>
                    <tr className="border-t border-foreground/[0.06]">
                      <th scope="row" className="font-normal">
                        <button
                          type="button"
                          aria-expanded={open === area}
                          onClick={() => setOpen(open === area ? null : area)}
                          className={cn(cellButton, "flex min-h-8 w-full items-center gap-1.5 px-1.5 text-left text-xs", !hasArea(choice, area) && "text-default-400")}
                        >
                          <ChevronDown size={13} className={cn("shrink-0 text-default-400 transition-transform", open !== area && "-rotate-90")} />
                          {t(`areas.${area}`)}
                        </button>
                      </th>
                      {TOKEN_LIMIT_KINDS.map((kind) => <td key={kind} className="p-0.5">{cell(area, kind)}</td>)}
                      <td className="text-right"><div className="flex justify-end">{access(area)}</div></td>
                    </tr>
                    {open === area && (
                      <tr>
                        <td colSpan={TOKEN_LIMIT_KINDS.length + 2} className="rounded-xl bg-foreground/[0.03] px-4 py-2">
                          {list(inArea(area))}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
