import { CloudOff } from "lucide-react";
import { useTranslation } from "react-i18next";

import { offlineCopySupported, setOfflineCopy, useFillState, useOfflineCopyOn } from "@/api/offlineCache";
import { useTenant } from "@/auth/TenantContext";
import { ModalSection } from "@/components/ui/Modal";
import { ToggleSwitch } from "@/components/ui/fields";
import { locale } from "@/i18n";
import { shortAgo } from "@/lib/shortAgo";
import { useNow } from "@/lib/useNow";

/** The offline copy (#331) is off until the account switches it on for THIS
 *  device (#398): signing in from a computer that isn't yours must not leave
 *  the whole infrastructure in its browser. */
export function OfflineCopySection() {
  const { t } = useTranslation("settings");
  const on = useOfflineCopyOn();
  const supported = offlineCopySupported();
  return (
    <ModalSection icon={CloudOff} title={t("offline.title")}>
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
      {on && <FillStatus />}
    </ModalSection>
  );
}

/** `210 MB`, `1.4 MB`, `640 kB`, in the user's language. */
const sizeOf = (bytes: number) => {
  const mega = bytes >= 1e6;
  return (bytes / (mega ? 1e6 : 1e3)).toLocaleString(locale(), {
    style: "unit",
    unit: mega ? "megabyte" : "kilobyte",
    maximumFractionDigits: mega && bytes < 1e7 ? 1 : 0,
  });
};

/** Whether the active workspace can be read offline yet (#537): going offline
 *  before the copy is whole leaves pages out, and nothing else says so. */
function FillStatus() {
  const { t } = useTranslation(["settings", "common"]);
  const { activeTenantId } = useTenant();
  const { record, progress } = useFillState(activeTenantId);
  const now = useNow();
  const age = record?.savedAt == null ? null : shortAgo(record.savedAt, now);
  const ago = age === null || age === t("common:time.justNow") ? age : t("common:time.ago", { age });
  const incomplete = !progress && !!record && record.missing > 0;
  return (
    <div role="status" className="space-y-1 text-xs text-default-500">
      <p className={incomplete ? "text-warning" : undefined}>
        {progress
          ? t("offline.saving", progress)
          : incomplete
            ? t("offline.incomplete")
            : ago
              ? record?.bytes
                ? t("offline.savedSize", { ago, size: sizeOf(record.bytes) })
                : t("offline.saved", { ago })
              : t("offline.notSaved")}
      </p>
      {/* What there is to read if IPMaze went down now (#755). */}
      {(progress || incomplete) && ago && <p>{t("offline.lastWhole", { ago })}</p>}
    </div>
  );
}
