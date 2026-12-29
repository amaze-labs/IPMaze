import { Building2, Cable, Cloud, Gauge, MapPin, PanelTop, Shuffle, Split, SquareDashed, Wifi } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Segmented } from "@/components/common/Segmented";

const ON_PREMISES = [
  { id: "hardware", icon: PanelTop },
  { id: "cabling", icon: Cable },
  { id: "wifi", icon: Wifi },
  { id: "speed", icon: Gauge },
] as const;
const CLOUD = [
  { id: "vnet", icon: SquareDashed },
  { id: "gateways", icon: Shuffle },
  { id: "lb", icon: Split },
  { id: "region", icon: MapPin },
] as const;

/** The first choice of the site form (#717): what kind of site, and what
 *  only that kind has. */
export function SiteTypeChoice({ cloud, onChange }: { cloud: boolean; onChange: (cloud: boolean) => void }) {
  const { t } = useTranslation("sites");
  return (
    <div className="flex flex-col gap-4 border-b border-foreground/[0.08] pb-5">
      <Segmented<"onPremises" | "cloud">
        label={t("form.type.aria")}
        value={cloud ? "cloud" : "onPremises"}
        onChange={(v) => onChange(v === "cloud")}
        options={[
          { id: "onPremises", label: t("form.type.onPremises"), icon: <Building2 size={14} aria-hidden /> },
          { id: "cloud", label: t("form.type.cloud"), icon: <Cloud size={14} aria-hidden /> },
        ]}
        className="w-full [&>button]:flex-1"
      />
      <div>
        <p className="mb-3 text-xs text-default-500">{cloud ? t("form.onlyCloud") : t("form.onlyOnPremises")}</p>
        <ul className="grid grid-cols-1 gap-x-8 gap-y-3 sm:grid-cols-2">
          {(cloud ? CLOUD : ON_PREMISES).map(({ id, icon: Icon }) => (
            <li key={id} className="flex gap-3">
              <Icon size={16} aria-hidden className="mt-0.5 shrink-0 text-primary" />
              <span className="flex min-w-0 flex-col">
                <span className="text-sm font-medium">{t(`form.features.${id}.title`)}</span>
                <span className="text-xs text-default-400">{t(`form.features.${id}.text`)}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
