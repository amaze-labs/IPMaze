import { Fragment } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import { useTenant } from "@/auth/TenantContext";
import { locale } from "@/i18n";

const SENTENCES = {
  note: { one: "note.service", several: "note.serviceOfAny" },
  list: { one: "list.service", several: "list.serviceOfAny" },
} as const;

/** The sentence that sends to a service token instead of a personal one
 *  (#741), with a link to the tokens of each tenant the reader administers.
 *  Nothing without one: nobody else can open them. */
export function ServiceTokenLinks({
  where,
  className,
  onLeave,
}: {
  where: keyof typeof SENTENCES;
  className?: string;
  /** The link leaves the dialog it is in. */
  onLeave: () => void;
}) {
  const { t } = useTranslation("tokenLimits");
  const { tenants } = useTenant();
  const own = tenants.filter((w) => w.role === "admin" && !w.mfa_blocked);
  if (own.length === 0) return null;

  const link = (id: string, text?: string) => (
    <Link to={`/workspaces/${id}?tab=tokens`} onClick={onLeave} className="font-medium text-link hover:underline">
      {text}
    </Link>
  );
  let next = 0;
  return (
    <p className={className}>
      {own.length === 1 ? (
        <Trans t={t} i18nKey={SENTENCES[where].one} values={{ name: own[0].name }} components={{ anchor: link(own[0].id) }} />
      ) : (
        <Trans
          t={t}
          i18nKey={SENTENCES[where].several}
          components={{
            links: (
              <span>
                {new Intl.ListFormat(locale(), { type: "disjunction" })
                  .formatToParts(own.map((w) => w.name))
                  .map((part, i) => (
                    <Fragment key={i}>{part.type === "element" ? link(own[next++].id, part.value) : part.value}</Fragment>
                  ))}
              </span>
            ),
          }}
        />
      )}
    </p>
  );
}
