import type { ReactElement } from "react";
import { Trash2, ArrowLeftRight } from "lucide-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import type { SiteVpn } from "@/api/schemas";
import { deleteSiteVpn, updateSiteVpn } from "@/api/endpoints/siteVpns";
import { useCanChange } from "@/auth/siteAccess";
import { Button } from "@/components/ui/Button";
import { Tooltip } from "@/components/ui/Tooltip";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { invalidateSiteVpns } from "./SiteVpnAddRow";

/**
 * The per-tunnel actions: swap the stored A/B roles, and delete. `vpn` is
 * the stored record (swap needs both raw ends); while it is not loaded yet
 * swap stays disabled. In a read-only scope both are disabled and explain
 * why on hover.
 */
export function SiteVpnRowActions({
  vpnId,
  vpn,
}: {
  vpnId: string;
  vpn?: SiteVpn;
}) {
  const { t } = useTranslation("sites");
  const queryClient = useQueryClient();
  const canWrite = useCanChange(vpnId);

  const deleteMutation = useMutation({
    mutationFn: deleteSiteVpn,
    onSuccess: () => invalidateSiteVpns(queryClient),
  });

  const swapMutation = useMutation({
    // Both ends are there: one with a hidden end can't be changed (#742).
    mutationFn: (v: SiteVpn) =>
      updateSiteVpn(v.id, {
        site_a_id: v.site_b_id!,
        site_b_id: v.site_a_id!,
        ip_a: v.ip_b!,
        ip_b: v.ip_a!,
      }),
    onSuccess: () => invalidateSiteVpns(queryClient),
  });

  const hint = (label: string, button: ReactElement) =>
    canWrite ? (
      <Tooltip content={label}>{button}</Tooltip>
    ) : (
      <ReadOnlyTooltip show>{button}</ReadOnlyTooltip>
    );

  return (
    <div className="inline-flex items-center gap-0.5 shrink-0">
      {hint(
        t("vpn.swapSides"),
        <Button
          isIconOnly
          size="sm"
          variant="ghost"
          className="!rounded-full !w-7 !h-7 !min-w-0"
          onPress={() => vpn && swapMutation.mutate(vpn)}
          isLoading={swapMutation.isPending}
          isDisabled={!canWrite || !vpn}
          aria-label={t("vpn.swapSides")}
        >
          <ArrowLeftRight size={13} className="text-default-400" />
        </Button>
      )}
      {hint(
        t("vpn.removeTunnel"),
        <Button
          isIconOnly
          size="sm"
          variant="ghost"
          className="!rounded-full !w-7 !h-7 !min-w-0 text-danger"
          onPress={() => deleteMutation.mutate(vpnId)}
          isLoading={deleteMutation.isPending}
          isDisabled={!canWrite}
          aria-label={t("vpn.removeTunnel")}
        >
          <Trash2 size={13} />
        </Button>
      )}
    </div>
  );
}
