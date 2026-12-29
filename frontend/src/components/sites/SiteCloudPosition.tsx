import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/Button";
import { regionPlaces } from "@/lib/cloudRegions";

/** Where a cloud site without coordinates lands on the map (#717): near its
 *  region's city, or nowhere. A code two providers use for two cities is
 *  asked, and the answer goes in the region's text. */
export function SiteCloudPosition({
  region,
  onRegionChange,
  onSetExact,
}: {
  region: string;
  onRegionChange: (region: string) => void;
  onSetExact: () => void;
}) {
  const { t } = useTranslation("sites");
  const places = regionPlaces(region);
  const near = places.length === 1 ? places[0].city : null;
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-foreground/[0.08] p-3.5">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium">{near ? t("form.map.near", { city: near }) : t("form.map.none")}</p>
          <p className="text-xs text-default-400">
            {near
              ? t("form.map.estimated")
              : places.length > 1
                ? t("form.map.which")
                : region.trim()
                  ? t("form.map.unknown")
                  : t("form.map.noRegion")}
          </p>
        </div>
        <Button variant="outline" size="sm" onPress={onSetExact} className="shrink-0">
          <span className="sm:hidden">{t("form.map.exactShort")}</span>
          <span className="hidden sm:inline">{t("form.map.exact")}</span>
        </Button>
      </div>
      {places.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {places.map((p) => (
            <Button key={p.city} variant="outline" size="sm" onPress={() => onRegionChange(`${region.trim()} (${p.city})`)}>
              {p.city}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
