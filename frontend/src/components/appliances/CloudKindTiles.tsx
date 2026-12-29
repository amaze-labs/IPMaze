import { Router } from "lucide-react";
import { useTranslation } from "react-i18next";

import { CLOUD_APPLIANCE_KINDS, type CloudApplianceKind } from "@/api/schemas";
import { KIND_ICON, KIND_LABEL } from "@/components/appliances/parts";
import { fieldLabel } from "@/components/ui/fields";
import { cn } from "@/lib/utils";

/** What can be added at a cloud site (#717): the provider's components, or a
 *  router that runs on a machine of ours (a firewall). */
export type CloudTile = CloudApplianceKind | "router";

export function CloudKindTiles({ value, onChange }: { value: CloudTile; onChange: (v: CloudTile) => void }) {
  const { t } = useTranslation("appliances");
  return (
    <div>
      <span className={fieldLabel}>{t("form.type")}</span>
      <div role="group" aria-label={t("form.type")} className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
        {([...CLOUD_APPLIANCE_KINDS, "router"] as const).map((k) => {
          const Icon = k === "router" ? Router : KIND_ICON[k];
          const on = value === k;
          return (
            <button
              key={k}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(k)}
              className={cn(
                "flex min-h-[78px] flex-col items-start justify-between gap-3 rounded-xl border p-3 text-left text-[13px] font-medium transition-colors",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary",
                on ? "border-primary bg-primary/15" : "border-foreground/[0.08] hover:border-foreground/20",
              )}
            >
              <Icon size={16} aria-hidden className="text-primary" />
              {k === "router" ? t("cloud.virtualRouter") : KIND_LABEL[k]}
            </button>
          );
        })}
      </div>
      <p className="mt-2 text-xs text-default-400">
        {t(`cloud.hint.${value}`)}
        {value !== "router" && <> {t("cloud.routerInstead")}</>}
      </p>
    </div>
  );
}
