import { useId, type ReactNode } from "react";
import { Building2, Check, Home, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { TokenWorkspaces } from "@/api/schemas";
import { useTenant } from "@/auth/TenantContext";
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
      <div className="overflow-hidden rounded-[14px] border border-foreground/[0.08]">
        {options.length > 0 && (
          <Row
            name={id}
            on={!every}
            title={single ? t("worksIn.onlyOne", { name: single.name }) : t("worksIn.only")}
            onPick={() => onChange({ ...value, every: false })}
          >
            {!every && !single && (
              <div className="flex flex-wrap gap-2 pb-3 pl-[42px] pr-3.5">
                {options.map((o) => (
                  <label
                    key={o.key}
                    className={cn(
                      "inline-flex h-8 min-w-0 cursor-pointer items-center gap-2 rounded-[10px] border px-3 text-[13px] transition-colors has-[:focus-visible]:ring-1 has-[:focus-visible]:ring-primary/60",
                      o.on ? "border-primary/50 bg-primary/10" : "border-foreground/[0.12] text-default-600 hover:text-foreground",
                    )}
                  >
                    <input
                      type="checkbox"
                      className="sr-only"
                      checked={o.on}
                      onChange={() => onChange({ every: false, picked: o.toggled })}
                    />
                    <span
                      aria-hidden
                      className={cn(
                        "grid size-4 shrink-0 place-items-center rounded-[5px] border",
                        o.on ? "border-primary bg-primary text-primary-foreground" : "border-default-400",
                      )}
                    >
                      {o.on && <Check size={11} strokeWidth={3} />}
                    </span>
                    <o.icon size={14} aria-hidden className="shrink-0" />
                    <span className="truncate">{o.name}</span>
                  </label>
                ))}
              </div>
            )}
          </Row>
        )}
        <Row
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

function Row({
  name,
  on,
  title,
  hint,
  onPick,
  children,
}: {
  name: string;
  on: boolean;
  title: string;
  hint?: string;
  onPick: () => void;
  children?: ReactNode;
}) {
  return (
    <div className={cn("border-foreground/[0.08] not-first:border-t", on && "bg-primary/[0.07]")}>
      <label className="flex cursor-pointer items-start gap-3 px-3.5 py-3 has-[:focus-visible]:ring-1 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-primary/60">
        <input type="radio" name={name} className="sr-only" checked={on} onChange={onPick} />
        <span
          aria-hidden
          className={cn(
            "mt-px grid size-[18px] shrink-0 place-items-center rounded-full border-2",
            on ? "border-primary bg-primary" : "border-default-400",
          )}
        >
          {on && <span className="size-[7px] rounded-full bg-primary-foreground" />}
        </span>
        <span className="min-w-0">
          <span className="block text-sm">{title}</span>
          {hint && <span className="block text-xs text-default-500">{hint}</span>}
        </span>
      </label>
      {children}
    </div>
  );
}
