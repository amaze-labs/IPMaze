import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Segmented } from "@/components/common/Segmented";
import {
  commonAlias,
  commonMode,
  hasArea,
  levelOf,
  modesOf,
  setAlias,
  setMode,
  writes,
  type Catalogue,
  type Choice,
  type Mode,
  type Property,
} from "@/lib/tokenLimits";
import { cn } from "@/lib/utils";

const MODES: Mode[] = ["none", "read", "write", "both"];
// Reading in the accent, writing in the warning tint; the words and letters
// say it too.
const TINT: Record<Mode, string | undefined> = {
  none: "bg-foreground/10",
  read: undefined,
  write: "bg-warning/20",
  both: "bg-linear-to-r from-primary/20 to-warning/25",
};

/** Closed, read, written or both. The control alone: what it changes is the
 *  caller's. Writing is there only for a token that can. */
export function ModeSwitch({
  label,
  value,
  possible,
  readOnly,
  compact = false,
  onChange,
}: {
  label: string;
  value: Mode | null;
  possible: Mode[];
  readOnly?: boolean;
  /** Letters in place of the words. */
  compact?: boolean;
  onChange: (mode: Mode) => void;
}) {
  const { t } = useTranslation("tokenLimits");
  return (
    <Segmented
      size="sm"
      label={label}
      value={value}
      onChange={onChange}
      // Four choices in words are wider than a phone: two by two there.
      className={compact || readOnly ? undefined : "max-sm:grid max-sm:h-auto max-sm:w-full max-sm:auto-rows-[2rem] max-sm:grid-cols-2 max-sm:rounded-2xl"}
      options={MODES.filter((m) => !readOnly || m === "none" || m === "read").map((m) => ({
        id: m,
        label: t(compact ? `modes.letters.${m}` : `modes.${m}`),
        title: compact ? t(`modes.${m}`) : undefined,
        isDisabled: !possible.includes(m),
        onClass: TINT[m],
      }))}
    />
  );
}

/** What the token does with a group of properties, or with one, and whether
 *  the names among them are aliases. */
export function AccessSwitch({
  label,
  props,
  catalogue,
  choice,
  compact,
  onChange,
}: {
  label: string;
  props: Property[];
  catalogue: Catalogue;
  choice: Choice;
  compact?: boolean;
  onChange: (choice: Choice) => void;
}) {
  const { t } = useTranslation("tokenLimits");
  const mode = commonMode(choice, props);
  if (mode === null) return <span className="shrink-0 text-xs text-default-400">{t("modes.noAccess")}</span>;
  const alias = commonAlias(choice, props);
  return (
    <div className={cn("flex shrink-0 flex-wrap items-center gap-2", compact ? "sm:justify-end" : "max-sm:w-full @lg:justify-end")}>
      {mode === "mixed" && <span className="text-[11px] text-default-500">{t("modes.mixed")}</span>}
      {alias !== null && (
        <button
          type="button"
          aria-pressed={alias}
          title={t("alias.hint")}
          onClick={() => onChange(setAlias(catalogue, choice, props, !alias))}
          className={cn(
            "h-7 rounded-full border border-dashed px-2.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60",
            alias ? "border-primary/60 bg-primary/10 text-foreground" : "border-foreground/15 text-default-500 hover:text-foreground",
          )}
        >
          {t("alias.label")}
        </button>
      )}
      <ModeSwitch
        label={label}
        value={mode === "mixed" ? null : mode}
        possible={modesOf(props.filter((p) => hasArea(choice, p.area)))}
        readOnly={catalogue.readOnly}
        compact={compact}
        onChange={(m) => onChange(setMode(catalogue, choice, props, m))}
      />
    </div>
  );
}

const READ = {
  show: "bg-primary",
  alias: "border border-dashed border-primary bg-primary/15",
  hide: "border border-foreground/20",
};

const written = (on: boolean) => (on ? "bg-warning" : "border border-foreground/20");

/** One property: its left half is reading, its right half writing. A property
 *  nobody writes, and a token that only reads, has one square; so has one
 *  that nobody reads. */
export function Mark({ level, write }: { level: keyof typeof READ | null; write: boolean | null }) {
  if (level === null) return <span aria-hidden className={cn("inline-block size-2.5 shrink-0 rounded-[3px]", written(!!write))} />;
  if (write === null) return <span aria-hidden className={cn("inline-block size-2.5 shrink-0 rounded-[3px]", READ[level])} />;
  return (
    <span aria-hidden className="inline-flex h-2.5 w-[18px] shrink-0 gap-px">
      <span className={cn("flex-1 rounded-l-[3px]", READ[level])} />
      <span className={cn("flex-1 rounded-r-[3px]", written(write))} />
    </span>
  );
}

export const PropertyMark = ({ choice, property }: { choice: Choice; property: Property }) => (
  <Mark level={property.readable ? levelOf(choice, property) : null} write={property.writable ? writes(choice, property) : null} />
);

/** What the marks say. */
export function MarkLegend({ readOnly }: { readOnly?: boolean }) {
  const { t } = useTranslation("tokenLimits");
  const items: { key: string; label: string; mark: ReactNode }[] = readOnly
    ? [
        { key: "read", label: t("modes.read"), mark: <Mark level="show" write={null} /> },
        { key: "alias", label: t("legend.alias"), mark: <Mark level="alias" write={null} /> },
        { key: "none", label: t("legend.nothing"), mark: <Mark level="hide" write={null} /> },
      ]
    : [
        { key: "read", label: t("modes.read"), mark: <Mark level="show" write={false} /> },
        { key: "write", label: t("modes.write"), mark: <Mark level="hide" write /> },
        { key: "both", label: t("modes.both"), mark: <Mark level="show" write /> },
        { key: "alias", label: t("legend.alias"), mark: <Mark level="alias" write={false} /> },
        { key: "none", label: t("legend.nothing"), mark: <Mark level="hide" write={false} /> },
        { key: "fixed", label: t("legend.fixed"), mark: <Mark level="show" write={null} /> },
        { key: "sent", label: t("legend.sent"), mark: <Mark level={null} write /> },
      ];
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-default-500">
      {items.map(({ key, label, mark }) => (
        <li key={key} className="flex items-center gap-1.5">{mark}{label}</li>
      ))}
    </ul>
  );
}

/** A value the token gets as an alias. */
export const AliasValue = ({ children }: { children: ReactNode }) => (
  <span className="min-w-0 truncate rounded-md border border-dashed border-primary/50 bg-primary/10 px-1.5 font-mono text-[11px] text-foreground">
    {children}
  </span>
);
