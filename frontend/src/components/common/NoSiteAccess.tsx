import { MapPin } from "lucide-react";
import { useTranslation } from "react-i18next";

import { EmptyState } from "@/components/common/EmptyState";

/** On every page of somebody whose access reaches no site (#742,
 *  `useSiteless`), in place of an empty list that asks for a first record.
 *  Never how many sites there are, nor which. */
export function NoSiteAccess({ className }: { className?: string }) {
  const { t } = useTranslation("tenants");
  return (
    <EmptyState
      icon={<MapPin size={24} />}
      title={t("access.nowhereTitle")}
      description={t("access.nowhereHint")}
      className={className}
    />
  );
}
