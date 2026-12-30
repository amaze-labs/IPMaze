import { Fragment, useState } from "react";
import { ChevronDown, Search } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import { TOKEN_LIMIT_KINDS, type TokenLimitArea, type TokenLimitKind } from "@/api/schemas";
import { tableHead } from "@/components/common/Section";
import { AccessSwitch, MarkLegend, ModeSwitch, PropertyMark } from "@/components/tokens/levels";
import { ActionToggle, RecordActions } from "@/components/tokens/RecordActions";
import { SelectInput, SelectItem, TextInput } from "@/components/ui/fields";
import {
  commonMode,
  countRead,
  countReadable,
  countWritten,
  hasArea,
  hasRecords,
  modesOf,
  nextMode,
  propertiesOf,
  setArea,
  setMode,
  type Catalogue,
  type Choice,
  type Mode,
  type Property,
} from "@/lib/tokenLimits";
import { cn } from "@/lib/utils";

const cellButton =
  "rounded-lg transition-colors hover:bg-foreground/[0.06] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60 disabled:pointer-events-none disabled:opacity-40";

/** Advanced → Map (#688): areas by kinds of information, one mark per
 *  property. A cell, a column or a row changes in one click; an area opens to
 *  its properties. On a phone, one area at a time. */
export function TokenLimitsMap({
  catalogue,
  choice,
  onChange,
}: {
  catalogue: Catalogue;
  choice: Choice;
  onChange: (choice: Choice) => void;
}) {
  const { t } = useTranslation("tokenLimits");
  const [open, setOpen] = useState<TokenLimitArea | null>(null);
  const [phoneArea, setPhoneArea] = useState<TokenLimitArea>("hosts");
  const [search, setSearch] = useState("");
  const all = propertiesOf(catalogue);
  const inArea = (area: TokenLimitArea) => all.filter((p) => p.area === area);
  const columns = TOKEN_LIMIT_KINDS.length + (catalogue.readOnly ? 2 : 4);

  const cycle = (props: Property[]) => {
    const mode = nextMode(choice, props);
    if (mode) onChange(setMode(catalogue, choice, props, mode));
  };
  const modeName = (props: Property[]) => t(`modes.${commonMode(choice, props) ?? "noAccess"}`);

  /** The whole area at once: closed, or open with every property the same. */
  const areaSwitch = (area: TokenLimitArea, compact: boolean) => {
    const props = inArea(area);
    const isOpen = hasArea(choice, area);
    const mode = commonMode(choice, props);
    // Open with every property closed is not the same as closed.
    const value: Mode | null = !isOpen ? "none" : mode === "mixed" || mode === "none" ? null : mode;
    return (
      <ModeSwitch
        label={t("map.wholeArea", { area: t(`areas.${area}`) })}
        value={value}
        possible={modesOf(props)}
        readOnly={catalogue.readOnly}
        compact={compact}
        onChange={(m) => onChange(setArea(catalogue, choice, area, m))}
      />
    );
  };

  const list = (props: Property[], withArea = false) => (
    <ul className="grid gap-x-8 md:grid-cols-2">
      {props.map((p) => (
        <li key={`${p.area}.${p.key}`} className="flex min-w-0 items-center justify-between gap-3 py-1.5">
          <span className="min-w-0">
            <span className="block truncate font-mono text-xs">{withArea ? `${p.area}.${p.key}` : p.key}</span>
            <span className="block truncate text-[11px] text-default-500">
              {t(!p.readable ? "legend.sent" : !catalogue.readOnly && !p.writable ? "legend.fixed" : `kinds.${p.kind}.title`)}
            </span>
          </span>
          <AccessSwitch
            compact
            label={`${t(`areas.${p.area}`)}, ${p.key}`}
            props={[p]}
            catalogue={catalogue}
            choice={choice}
            onChange={onChange}
          />
        </li>
      ))}
    </ul>
  );

  /** One area in full: under its row, and all there is on a phone. */
  const detail = (area: TokenLimitArea) => {
    const props = inArea(area);
    return (
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <p className="text-xs text-default-500">
            <Trans
              t={t}
              i18nKey={catalogue.readOnly ? "summary.reads" : "summary.readsAndWrites"}
              values={{ shown: countRead(choice, props), total: countReadable(props), written: countWritten(choice, props) }}
              components={{ b: <span className="font-medium text-foreground" /> }}
            />
          </p>
          <div className="flex flex-wrap items-center gap-2 max-sm:w-full">
            <span className="text-xs text-default-500">{t("map.setAll")}</span>
            {areaSwitch(area, false)}
          </div>
        </div>
        {hasArea(choice, area) && list(props)}
        {!catalogue.readOnly && hasArea(choice, area) && hasRecords(catalogue, area) && (
          <div className="border-t border-foreground/[0.06] pt-3">
            <RecordActions catalogue={catalogue} choice={choice} areas={[area]} onChange={onChange} />
          </div>
        )}
      </div>
    );
  };

  const cell = (area: TokenLimitArea, kind: TokenLimitKind) => {
    const props = inArea(area).filter((p) => p.kind === kind);
    if (props.length === 0) return null;
    return (
      <button
        type="button"
        disabled={!hasArea(choice, area)}
        onClick={() => cycle(props)}
        title={props.map((p) => p.key).join(", ")}
        aria-label={t("map.cell", { area: t(`areas.${area}`), kind: t(`kinds.${kind}.title`), mode: modeName(props) })}
        className={cn(cellButton, "flex min-h-8 w-full flex-wrap content-center gap-1 p-1.5")}
      >
        {props.map((p) => <PropertyMark key={p.key} choice={choice} property={p} />)}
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
          <div className="space-y-4 lg:hidden">
            <SelectInput
              label={t("map.area")}
              value={phoneArea}
              onChange={(k) => k != null && setPhoneArea(k as TokenLimitArea)}
            >
              {catalogue.areas.map((a) => (
                <SelectItem key={a.key} id={a.key} textValue={t(`areas.${a.key}`)}>
                  {t(`areas.${a.key}`)}
                </SelectItem>
              ))}
            </SelectInput>
            {detail(phoneArea)}
          </div>

          <div className="hidden space-y-3 lg:block">
            <p className="text-xs text-default-500">{t("map.help")}</p>
            <MarkLegend readOnly={catalogue.readOnly} />
            <table className="w-full table-fixed border-collapse text-left">
              <thead>
                <tr className="align-bottom">
                  <th scope="col" className={cn(tableHead, "w-[15%] px-1.5 pb-2")}>{t("map.area")}</th>
                  {TOKEN_LIMIT_KINDS.map((kind) => {
                    const props = all.filter((p) => p.kind === kind);
                    return (
                      <th key={kind} scope="col" className="p-0 pb-1 align-bottom">
                        <button
                          type="button"
                          onClick={() => cycle(props)}
                          aria-label={t("map.change", { what: t(`kinds.${kind}.title`), mode: modeName(props) })}
                          title={`${t(`kinds.${kind}.title`)}: ${t(`kinds.${kind}.hint`)}`}
                          className={cn(cellButton, "w-full hyphens-manual break-words px-1 py-1.5 text-left text-[11px] font-medium leading-tight text-default-500 hover:text-foreground")}
                        >
                          {t(`kinds.${kind}.short`)}
                        </button>
                      </th>
                    );
                  })}
                  <th scope="col" className={cn(tableHead, "pb-2 pl-2", catalogue.readOnly ? "w-20" : "w-36")}>{t("map.wholeRow")}</th>
                  {!catalogue.readOnly && (["create", "delete"] as const).map((action) => (
                    <th key={action} scope="col" className={cn(tableHead, "w-16 pb-2 text-center tracking-normal")}>{t(`records.${action}.short`)}</th>
                  ))}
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
                          <span className="min-w-0 break-words">{t(`areas.${area}`)}</span>
                        </button>
                      </th>
                      {TOKEN_LIMIT_KINDS.map((kind) => <td key={kind} className="p-0.5">{cell(area, kind)}</td>)}
                      <td className="pl-2">{areaSwitch(area, true)}</td>
                      {!catalogue.readOnly && (["create", "delete"] as const).map((action) => (
                        <td key={action}>
                          {hasRecords(catalogue, area) && (
                            <div className="flex justify-center">
                              <ActionToggle
                                action={action}
                                label={t(`records.${action}.in`, { area: t(`areas.${area}`) })}
                                catalogue={catalogue}
                                choice={choice}
                                areas={[area]}
                                onChange={onChange}
                              />
                            </div>
                          )}
                        </td>
                      ))}
                    </tr>
                    {open === area && (
                      <tr>
                        <td colSpan={columns} className="rounded-xl bg-foreground/[0.03] px-4 py-3">{detail(area)}</td>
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
