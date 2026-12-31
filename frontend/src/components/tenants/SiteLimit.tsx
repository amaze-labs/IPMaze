import { useEffect, useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, MapPin, Minus } from "lucide-react";
import { useTranslation } from "react-i18next";

import { listSites } from "@/api/endpoints/sites";
import type { SiteLimit } from "@/api/schemas";
import { CheckChip, CheckMark, ChoiceRow, choiceCard, choiceChips } from "@/components/common/ChoiceCard";
import { Fact } from "@/components/common/Fact";
import { fieldLabel } from "@/components/ui/fields";
import { formatList } from "@/lib/formatList";
import { seesNothing, type CanSee } from "@/lib/siteLimit";
import { cn } from "@/lib/utils";

/** The names of these sites of the workspace that is open, in its order. */
function useSiteNames(ids: string[]): string[] {
  const { data } = useQuery({ queryKey: ["sites"], queryFn: listSites });
  return (data ?? []).filter((s) => ids.includes(s.id)).map((s) => s.name);
}

/** What an access reaches (#742): the whole workspace, or some of its sites.
 *  In an invitation, in a member's window and in a service token's. */
export function SitesField({
  value,
  emptied,
  tries = 0,
  onChange,
}: {
  value: CanSee;
  /** The sites it was kept to are all gone: said without asking for one. */
  emptied?: boolean;
  /** How many saves were refused for want of a site: asking for one is a hint
   *  until then, or until the last one chosen is taken off. */
  tries?: number;
  onChange: (value: CanSee) => void;
}) {
  const { t } = useTranslation(["tenants", "errors"]);
  const { data: sites } = useQuery({ queryKey: ["sites"], queryFn: listSites });
  const id = useId();
  const [refused, setRefused] = useState(false);
  const field = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    setRefused(tries > 0);
    // The button is far below, in a token's window.
    if (tries) field.current?.scrollIntoView({ block: "nearest" });
  }, [tries]);
  const toggle = (site: string) => {
    const site_ids = value.site_ids.includes(site) ? value.site_ids.filter((x) => x !== site) : [...value.site_ids, site];
    setRefused(site_ids.length === 0);
    onChange({ ...value, site_ids });
  };
  const tone = emptied ? "text-warning" : refused ? "text-danger" : "text-default-500";

  return (
    <fieldset ref={field} className="min-w-0">
      <legend className={fieldLabel}>{t("sees.label")}</legend>
      <div className={choiceCard}>
        <ChoiceRow
          name={id}
          on={value.every}
          title={t("sees.every")}
          hint={t("sees.everyHint")}
          onPick={() => {
            setRefused(false);
            onChange({ ...value, every: true });
          }}
        />
        <ChoiceRow
          name={id}
          on={!value.every}
          title={t("sees.only")}
          onPick={() => onChange({ ...value, every: false })}
        >
          {!value.every && (
            <>
              {sites?.length === 0 && <p className="pb-3 pl-[42px] pr-3.5 text-xs text-default-500">{t("sees.noSites")}</p>}
              {!!sites?.length && (
                <div className={choiceChips}>
                  {sites.map((s) => (
                    <CheckChip key={s.id} icon={MapPin} on={value.site_ids.includes(s.id)} onToggle={() => toggle(s.id)}>
                      {s.name}
                    </CheckChip>
                  ))}
                </div>
              )}
              <label className="flex cursor-pointer items-center gap-2 pb-3 pl-[42px] pr-3.5 text-[13px] has-[:focus-visible]:underline">
                <input
                  type="checkbox"
                  className="sr-only"
                  checked={value.wifi_passwords}
                  onChange={() => onChange({ ...value, wifi_passwords: !value.wifi_passwords })}
                />
                <CheckMark on={value.wifi_passwords} />
                {t("sees.wifiPasswords")}
              </label>
            </>
          )}
        </ChoiceRow>
      </div>
      <p aria-live="polite" className={cn("mt-2 pl-1 text-xs empty:hidden", tone)}>
        {/* Keyed: the same words are read out again once they are an error. */}
        {seesNothing(value) && <span key={tone}>{emptied ? t("sees.emptied") : t("errors:site_access_empty")}</span>}
      </p>
    </fieldset>
  );
}

/** What somebody kept to these sites sees, and what they don't. */
export function SitesSummary({ value, canChange }: { value: CanSee; canChange: boolean }) {
  const { t } = useTranslation("tenants");
  const names = useSiteNames(value.site_ids);
  if (value.every || names.length === 0) return null;
  const rows: { seen: boolean; text: string }[] = [
    { seen: true, text: t("sees.summary.sites", { sites: formatList(names), count: names.length }) },
    ...(canChange ? [{ seen: true, text: t("sees.summary.changes") }] : []),
    { seen: value.wifi_passwords, text: t("sees.summary.wifiPasswords") },
    { seen: false, text: t("sees.summary.otherSites") },
    { seen: false, text: t("sees.summary.administration") },
    { seen: false, text: t("sees.summary.pages") },
  ];
  return (
    <div className="space-y-2.5 border-t border-foreground/[0.08] pt-4">
      <ul className="space-y-1.5 text-xs">
        {rows.map(({ seen, text }) => {
          const Icon = seen ? Check : Minus;
          return (
            <li key={text} className={cn("flex items-start gap-2", !seen && "text-default-500")}>
              <Icon size={14} aria-hidden className={cn("mt-px shrink-0", seen && "text-success-fg")} />
              <span className="min-w-0">
                <span className="sr-only">{t(seen ? "sees.summary.seen" : "sees.summary.unseen")}</span>
                {text}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="text-xs leading-relaxed text-default-500">{t("sees.freeText")}</p>
    </div>
  );
}

/** In a row: the sites an access is kept to, null = every one. */
export function SitesFact({ sites }: { sites: SiteLimit | null }) {
  const { t } = useTranslation("tenants");
  const names = useSiteNames(sites?.site_ids ?? []);
  if (!sites) return <Fact icon={MapPin}>{t("sees.everySite")}</Fact>;
  if (sites.site_ids.length === 0) return <Fact icon={MapPin} tone="warning">{t("sees.nowhere")}</Fact>;
  if (names.length === 1) return <Fact icon={MapPin}>{t("sees.onlyOne", { name: names[0] })}</Fact>;
  return (
    <Fact icon={MapPin}>
      <span title={formatList(names)}>{t("sees.some", { count: sites.site_ids.length })}</span>
    </Fact>
  );
}

/** In an invitation, for who gets it: the only sites they will see. */
export function InvitedSites({ names }: { names: string[] | null | undefined }) {
  const { t } = useTranslation("tenants");
  if (!names) return null;
  return (
    <p className="text-[13px] text-default-500">
      {names.length ? t("sees.invited", { sites: formatList(names) }) : t("sees.invitedNowhere")}
    </p>
  );
}
