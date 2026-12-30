import { useId } from "react";
import { addDays, addYears, endOfDay, format, isSameSecond, parseISO, startOfDay } from "date-fns";
import { useTranslation } from "react-i18next";

import { Segmented } from "@/components/common/Segmented";
import { fieldLabel, TextInput } from "@/components/ui/fields";
import { dateFnsLocale } from "@/lib/dateLocale";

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

/** When a token stops working by itself (#741). `stored` is the moment the
 *  token has now: a script may have set one that isn't the end of a day, and
 *  it stays as it is until another day is picked. */
export function ExpiryField({
  value,
  stored,
  onChange,
}: {
  value: Expiry;
  stored?: string | null;
  onChange: (value: Expiry) => void;
}) {
  const { t } = useTranslation(["tokenLimits", "errors"]);
  const id = useId();
  const at = expiresAt(value);
  const past = isPast(value);
  const kept = !!stored && value.preset === "date" && value.date === expiryOf(stored).date ? new Date(stored) : null;

  let hint: string | null = null;
  if (kept && !isSameSecond(kept, endOfDay(kept))) {
    hint = t("expiry.stopsOn", { date: format(kept, "PPp", { locale: dateFnsLocale() }) });
  } else if (value.preset === "date") hint = t("expiry.endOfDay");
  else if (at) hint = t("expiry.stopsOn", { date: format(at, "PP", { locale: dateFnsLocale() }) });

  return (
    <div>
      <p className={fieldLabel}>{t("expiry.label")}</p>
      <Segmented
        label={t("expiry.label")}
        value={value.preset}
        onChange={(preset) => onChange({ ...value, preset })}
        // Five choices are wider than a phone: they wrap there.
        className="max-sm:grid max-sm:h-auto max-sm:auto-rows-[2rem] max-sm:grid-cols-3 max-sm:rounded-[20px]"
        options={PRESETS.map((p) => ({ id: p, label: t(`expiry.${p}`) }))}
      />
      {value.preset === "date" && (
        <TextInput
          type="date"
          aria-label={t("expiry.dateAria")}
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
        {past ? t("errors:token_expiry_past") : hint}
      </p>
    </div>
  );
}
