import { useId } from "react";
import { Building2, Home, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { TokenWorkspaces } from "@/api/schemas";
import { useTenant } from "@/auth/TenantContext";
import { CheckChip, ChoiceRow, choiceCard, choiceChips } from "@/components/common/ChoiceCard";
import { fieldLabel } from "@/components/ui/fields";
import { cn } from "@/lib/utils";

/** `every`, or the ones picked: kept while Every is on, to go back to them. */
export type WorksIn = { every: boolean; picked: TokenWorkspaces };

export const isNowhere = ({ every, picked }: WorksIn) => !every && !picked.personal && picked.tenant_ids.length === 0;

export const sameWorkspaces = (a: TokenWorkspaces | null, b: TokenWorkspaces | null) =>
  a === null || b === null
    ? a === b
    : a.personal === b.personal && [...a.tenant_ids].sort().join() === [...b.tenant_ids].sort().join();

/** Where a personal token works (#741): the workspaces picked, or every one
 *  its owner can open. An account with one workspace is asked the same without
 *  the list: "every" follows it into the ones it joins later. */
export function WorkspacesField({
  value,
  emptied,
  onChange,
}: {
  value: WorksIn;
  /** The token's list was already empty: it works nowhere, and says so
   *  without asking for a workspace. */
  emptied?: boolean;
  onChange: (value: WorksIn) => void;
}) {
  const { t } = useTranslation(["tokenLimits", "common", "errors"]);
  const { tenants, hasPersonal } = useTenant();
  const id = useId();
  const { every, picked } = value;

  const options: { key: string; name: string; icon: LucideIcon; on: boolean; toggled: TokenWorkspaces }[] = [
    ...(hasPersonal
      ? [{ key: "personal", name: t("common:entities.personal"), icon: Home, on: picked.personal, toggled: { ...picked, personal: !picked.personal } }]
      : []),
    ...tenants.map((w) => {
      const on = picked.tenant_ids.includes(w.id);
      return {
        key: w.id,
        name: w.name,
        icon: Building2,
        on,
        toggled: { ...picked, tenant_ids: on ? picked.tenant_ids.filter((x) => x !== w.id) : [...picked.tenant_ids, w.id] },
      };
    }),
  ];
  const single = options.length === 1 && options[0].on ? options[0] : null;

  return (
    <fieldset className="min-w-0">
      <legend className={fieldLabel}>{t("worksIn.label")}</legend>
      <div className={choiceCard}>
        {options.length > 0 && (
          <ChoiceRow
            name={id}
            on={!every}
            title={single ? t("worksIn.onlyOne", { name: single.name }) : t("worksIn.only")}
            onPick={() => onChange({ ...value, every: false })}
          >
            {!every && !single && (
              <div className={choiceChips}>
                {options.map((o) => (
                  <CheckChip
                    key={o.key}
                    icon={o.icon}
                    on={o.on}
                    onToggle={() => onChange({ every: false, picked: o.toggled })}
                  >
                    {o.name}
                  </CheckChip>
                ))}
              </div>
            )}
          </ChoiceRow>
        )}
        <ChoiceRow
          name={id}
          on={every}
          title={t("worksIn.every")}
          hint={t("worksIn.everyHint")}
          onPick={() => onChange({ ...value, every: true })}
        />
      </div>
      <p aria-live="polite" className={cn("mt-2 pl-1 text-xs empty:hidden", emptied ? "text-warning" : "text-danger")}>
        {isNowhere(value) && (emptied ? t("worksIn.emptied") : t("errors:token_workspaces_empty"))}
      </p>
    </fieldset>
  );
}
