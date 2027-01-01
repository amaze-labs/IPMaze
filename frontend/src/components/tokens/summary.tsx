import { Trans, useTranslation } from "react-i18next";

import { locale } from "@/i18n";
import { countRead, countReadable, countWritten, does, hasArea, propertiesOf, type Catalogue, type Choice, type RecordAction } from "@/lib/tokenLimits";

/** The same in a few words: beside the closed limits, and in the list. */
export function BriefLimits({ catalogue, choice }: { catalogue: Catalogue; choice: Choice }) {
  const { t } = useTranslation("tokenLimits");
  if (choice === null) return t("limit.everything");
  const all = propertiesOf(catalogue);
  return t(catalogue.readOnly ? "limit.reads" : "limit.readsAndWrites", {
    shown: countRead(choice, all),
    total: all.length,
    written: countWritten(choice, all),
  });
}

/** What the choice comes to, in words: the window's footer. */
export function LimitsSummary({ catalogue, choice }: { catalogue: Catalogue; choice: Choice }) {
  const { t } = useTranslation("tokenLimits");
  const b = { b: <span className="font-medium text-foreground" /> };
  if (choice === null) {
    return <Trans t={t} i18nKey={catalogue.readOnly ? "summary.everything" : "summary.everythingWritten"} components={b} />;
  }
  const all = propertiesOf(catalogue);
  const areas = (action: RecordAction) =>
    catalogue.areas.filter((a) => hasArea(choice, a.key) && does(catalogue, choice, action, a.key)).map((a) => t(`areas.${a.key}`));
  const said = (names: string[]) =>
    names.length > 3
      ? t("summary.kinds", { count: names.length })
      : new Intl.ListFormat(locale(), { type: "conjunction" }).format(names);

  let records: string | null = null;
  if (!catalogue.readOnly) {
    const create = areas("create");
    const remove = areas("delete");
    if (create.length + remove.length === 0) records = t("summary.neverBoth");
    else if (create.join() === remove.join()) records = t("summary.createsAndDeletes", { what: said(create) });
    else {
      records = [
        create.length ? t("summary.creates", { what: said(create) }) : t("summary.neverCreates"),
        remove.length ? t("summary.deletes", { what: said(remove) }) : t("summary.neverDeletes"),
      ].join(" ");
    }
  }
  return (
    <>
      <Trans
        t={t}
        i18nKey={catalogue.readOnly ? "summary.reads" : "summary.readsAndWrites"}
        values={{ shown: countRead(choice, all), total: countReadable(all), written: countWritten(choice, all) }}
        components={b}
      />
      {records && ` ${records}`}
      {` ${t("summary.later")}`}
    </>
  );
}
