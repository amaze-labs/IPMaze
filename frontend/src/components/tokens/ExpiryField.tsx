import { useId } from "react";
import { addDays, addYears, endOfDay, format, isSameSecond, parseISO, startOfDay } from "date-fns";
import { useTranslation } from "react-i18next";

import { Segmented } from "@/components/common/Segmented";
import { fieldLabel, TextInput } from "@/components/ui/fields";
import { lastDay } from "@/lib/accessEnd";

const PRESETS = ["never", "days30", "days90", "year", "date"] as const;
type Preset = (typeof PRESETS)[number];

/** What is picked; `date` is the day in the date field, `yyyy-MM-dd`. */
export type Expiry = { preset: Preset; date: string };

/** A token that has a date opens on it, one without on Never. */
export const expiryOf = (stored?: string | null): Expiry =>
  stored ? { preset: "date", date: format(new Date(stored), "yyyy-MM-dd") } : { preset: "never", date: "" };

/** The moment it stops, always the end of a day where the user is. Null =
 *  never; undefined = a day not picked yet. */
export function expiresAt({ preset, date }: Expiry): Date | null | undefined {
  const now = new Date();
  if (preset === "never") return null;
  if (preset === "days30") return endOfDay(addDays(now, 30));
  if (preset === "days90") return endOfDay(addDays(now, 90));
  if (preset === "year") return endOfDay(addYears(now, 1));
  const day = parseISO(date);
  return Number.isNaN(day.getTime()) ? undefined : endOfDay(day);
}

export const isPast = (expiry: Expiry) => {
  const at = expiresAt(expiry);
  return !!at && at < startOfDay(new Date());
};

export const isSameExpiry = (a: Expiry, b: Expiry) =>
  a.preset === b.preset && (a.preset !== "date" || a.date === b.date);

/** When a token stops working by itself (#741), or with other words when a
 *  member's access ends (#742). `stored` is the moment there is now: a script
 *  may have set one that isn't the end of a day, and it stays as it is until
 *  another day is picked. */
export function ExpiryField({
  value,
  stored,
  onChange,
  presets = PRESETS,
  label,
  dateLabel,
  past: pastText,
  onDay,
}: {
  value: Expiry;
  stored?: string | null;
  onChange: (value: Expiry) => void;
  presets?: readonly Preset[];
  /** The words of what isn't a token. `onDay`: what happens, and when. */
  label?: string;
  dateLabel?: string;
  past?: string;
  onDay?: (date: string) => string;
}) {
  const { t } = useTranslation(["tokenLimits", "errors"]);
  const id = useId();
  const at = expiresAt(value);
  const past = isPast(value);
  const kept = !!stored && isSameExpiry(value, expiryOf(stored)) ? new Date(stored) : null;
  const says = onDay ?? ((date: string) => t("expiry.stopsOn", { date }));

  let hint: string | null = null;
  if (kept && !isSameSecond(kept, endOfDay(kept))) hint = says(lastDay(kept));
  else if (value.preset === "date" && !onDay) hint = t("expiry.endOfDay");
  else if (at) hint = says(lastDay(at));

  return (
    <div>
      <p className={fieldLabel}>{label ?? t("expiry.label")}</p>
      <Segmented
        label={label ?? t("expiry.label")}
        value={value.preset}
        onChange={(preset) => onChange({ ...value, preset })}
        // Five choices are wider than a phone, and four than a narrow column
        // in some languages: three in a row there, a wrap where it is needed here.
        className="max-w-full max-sm:grid max-sm:h-auto max-sm:auto-rows-[2rem] max-sm:grid-cols-3 max-sm:rounded-[20px] sm:h-auto sm:flex-wrap sm:rounded-[20px] sm:[&>button]:h-[30px]"
        options={presets.map((p) => ({ id: p, label: t(`expiry.${p}`) }))}
      />
      {value.preset === "date" && (
        <TextInput
          type="date"
          aria-label={dateLabel ?? t("expiry.dateAria")}
          aria-describedby={`${id}-hint`}
          className="mt-2 w-full sm:w-52"
          min={format(new Date(), "yyyy-MM-dd")}
          value={value.date}
          onValueChange={(date) => onChange({ preset: "date", date })}
          isInvalid={past}
          autoFocus={!value.date}
        />
      )}
      <p id={`${id}-hint`} aria-live="polite" className={past ? "mt-2 pl-1 text-xs text-danger" : "mt-2 pl-1 text-xs text-default-500 empty:hidden"}>
        {past ? (pastText ?? t("errors:token_expiry_past")) : hint}
      </p>
    </div>
  );
}
