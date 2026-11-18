import { useTranslation } from "react-i18next";

import { offlineCopySupported, setOfflineCopy, useOfflineCopyOn } from "@/api/offlineCache";
import { ModalSection } from "@/components/ui/Modal";
import { ToggleSwitch } from "@/components/ui/fields";

/** The offline copy (#331) is off until the account switches it on for THIS
 *  device (#398): signing in from a computer that isn't yours must not leave
 *  the whole infrastructure in its browser. */
export function OfflineCopySection() {
  const { t } = useTranslation("settings");
  const on = useOfflineCopyOn();
  const supported = offlineCopySupported();
  return (
    <ModalSection title={t("offline.title")}>
      <p className="-mt-2 text-xs leading-relaxed text-default-500">{t("offline.hint")}</p>
      <ToggleSwitch
        size="sm"
        isSelected={on}
        isDisabled={!supported}
        onValueChange={(next) => void setOfflineCopy(next)}
        className="py-1">
        <span className="ml-1 flex min-w-0 flex-col">
          <span className="text-sm font-medium">{t("offline.toggle")}</span>
          <span className="text-xs text-default-400">
            {supported ? t("offline.toggleHint") : t("offline.unsupported")}
          </span>
        </span>
      </ToggleSwitch>
    </ModalSection>
  );
}
