import { ReactElement, useMemo } from "react";
import { Trash2, ArrowLeftRight } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Site, SiteVpn } from "@/api/schemas";
import {
  deleteSiteVpn,
  listSiteVpns,
  updateSiteVpn,
} from "@/api/endpoints/siteVpns";
import { listSites } from "@/api/endpoints/sites";
import { useTenant } from "@/auth/TenantContext";
import { Button } from "@/components/ui/Button";
import { Tooltip } from "@/components/ui/Tooltip";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { SiteVpnAddRow, invalidateSiteVpns } from "./SiteVpnAddRow";

const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium pl-1 mb-1.5";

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
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();

  const deleteMutation = useMutation({
    mutationFn: deleteSiteVpn,
    onSuccess: () => invalidateSiteVpns(queryClient),
  });

  const swapMutation = useMutation({
    mutationFn: (v: SiteVpn) =>
      updateSiteVpn(v.id, {
        site_a_id: v.site_b_id,
        site_b_id: v.site_a_id,
        ip_a: v.ip_b,
        ip_b: v.ip_a,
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
        "Swap sides",
        <Button
          isIconOnly
          size="sm"
          variant="ghost"
          className="!rounded-full !w-7 !h-7 !min-w-0"
          onPress={() => vpn && swapMutation.mutate(vpn)}
          isLoading={swapMutation.isPending}
          isDisabled={!canWrite || !vpn}
          aria-label="Swap sides"
        >
          <ArrowLeftRight size={13} className="text-default-400" />
        </Button>
      )}
      {hint(
        "Remove tunnel",
        <Button
          isIconOnly
          size="sm"
          variant="ghost"
          className="!rounded-full !w-7 !h-7 !min-w-0 text-danger"
          onPress={() => deleteMutation.mutate(vpnId)}
          isLoading={deleteMutation.isPending}
          isDisabled={!canWrite}
          aria-label="Remove tunnel"
        >
          <Trash2 size={13} />
        </Button>
      )}
    </div>
  );
}

/**
 * Render and manage all site-to-site VPNs that touch a given site (the
 * site form modal's compact list).
 *
 * VPN records are SYMMETRIC: a single row stores both endpoints. From
 * the perspective of `siteId` we always show this side first (peer
 * site, this IP, peer IP), regardless of whether `siteId` is stored as
 * site_a or site_b in the record. The "swap" button flips the A/B
 * roles in the underlying record so users can correct accidental
 * inversions without re-creating the tunnel.
 */
export function SiteVpnSection({ siteId }: { siteId: string }) {
  const vpnsQuery = useQuery({
    queryKey: ["site-vpns", siteId],
    queryFn: () => listSiteVpns(siteId),
  });
  const sitesQuery = useQuery({
    queryKey: ["sites"],
    queryFn: listSites,
  });

  const vpns = vpnsQuery.data ?? [];
  const siteById = useMemo(() => {
    const m = new Map<string, Site>();
    for (const s of sitesQuery.data ?? []) m.set(s.id, s);
    return m;
  }, [sitesQuery.data]);

  return (
    <div className="space-y-3">
      <div className="flex items-baseline justify-between">
        <span className={fieldLabel + " !mb-0"}>Site-to-site VPNs</span>
        <span className="text-[10px] text-default-500 font-mono">
          {vpns.length}
        </span>
      </div>

      {/* Existing tunnels */}
      {vpns.length > 0 && (
        <ul className="space-y-2">
          {vpns.map((vpn) => {
            const thisIsA = vpn.site_a_id === siteId;
            const thisIp = thisIsA ? vpn.ip_a : vpn.ip_b;
            const peerId = thisIsA ? vpn.site_b_id : vpn.site_a_id;
            const peerIp = thisIsA ? vpn.ip_b : vpn.ip_a;
            const peer = siteById.get(peerId);
            return (
              <li
                key={vpn.id}
                className="flex items-center gap-2 rounded-xl bg-foreground/[0.03] border border-foreground/[0.08] px-3 py-2"
              >
                <div className="flex-1 min-w-0 flex items-center gap-2 text-xs">
                  <span className="font-mono text-foreground truncate">
                    {thisIp}
                  </span>
                  <ArrowLeftRight
                    size={11}
                    className="text-default-400 shrink-0"
                  />
                  <span className="text-default-500 truncate">
                    {peer?.name ?? "—"}
                  </span>
                  <span className="text-default-400">·</span>
                  <span className="font-mono text-foreground truncate">
                    {peerIp}
                  </span>
                </div>
                <SiteVpnRowActions vpnId={vpn.id} vpn={vpn} />
              </li>
            );
          })}
        </ul>
      )}

      <SiteVpnAddRow siteId={siteId} />
    </div>
  );
}
