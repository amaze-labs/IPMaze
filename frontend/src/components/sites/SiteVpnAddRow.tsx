import i18n from "@/i18n";
import { useMemo, useState } from "react";
import { Plus, ArrowLeftRight } from "lucide-react";
import {
  QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import type { Site } from "@/api/schemas";
import { createSiteVpn } from "@/api/endpoints/siteVpns";
import { SITES_OVERVIEW_KEY, listSites, listSitesOverview } from "@/api/endpoints/sites";
import { useSiteAccess } from "@/auth/siteAccess";
import { useTenant } from "@/auth/TenantContext";
import { sitePosition } from "@/lib/siteFormat";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { ComboBoxInput, TextInput } from "@/components/ui/fields";
import { Tooltip } from "@/components/ui/Tooltip";

/** Every VPN write refreshes the VPN lists AND the sites overview, whose
 *  `vpns[]` (the detail's links section, the cards' peer chips) is built
 *  from the same rows. */
export function invalidateSiteVpns(queryClient: QueryClient) {
  queryClient.invalidateQueries({ queryKey: ["site-vpns"] });
  queryClient.invalidateQueries({ queryKey: SITES_OVERVIEW_KEY });
}

// From `sm` the row is one line: the fields blend with the dashed pill — no
// border, transparent ground, a subtle hover / focus tint — so the draft
// reads like a saved tunnel row. Below `sm` it stacks (#171) and the fields
// keep their normal shell, so each one reads as something to fill in.
const compactInputClass =
  "sm:!min-h-0 sm:h-7 sm:px-1.5 sm:py-0 sm:rounded-medium sm:!border-0 sm:!bg-transparent sm:!shadow-none sm:hover:!bg-foreground/[0.04] sm:focus:!bg-foreground/[0.05] sm:!text-xs placeholder:text-default-500";

const siteSub = (s: Site, address: string | null | undefined) => {
  if (address) return address;
  const p = sitePosition(s);
  if (p?.estimated) return `${p.place} · ${i18n.t("sites:position.estimated")}`;
  return p ? `${p.lat.toFixed(2)}, ${p.lon.toFixed(2)}` : undefined;
};

/**
 * The "add a site-to-site VPN" row, from the perspective of `siteId`: this
 * site's endpoint, the peer site, the peer's endpoint. The tunnel is saved
 * as soon as the row is submitted (no batch with any parent form), with
 * `siteId` stored as site_a. Renders nothing but the error / hint lines in
 * a read-only (viewer) scope. Lives in the detail's Links section.
 */
export function SiteVpnAddRow({ siteId }: { siteId: string }) {
  const { t } = useTranslation("sites");
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const { limited } = useSiteAccess();

  const sitesQuery = useQuery({
    queryKey: ["sites"],
    queryFn: listSites,
  });
  const sites = sitesQuery.data ?? [];
  const overviews = useQuery({ queryKey: SITES_OVERVIEW_KEY, queryFn: listSitesOverview }).data;
  const addressOf = (id: string) => overviews?.find((o) => o.site_id === id)?.main_public_address;

  const otherSites = useMemo(
    () => sites.filter((s) => s.id !== siteId),
    [sites, siteId]
  );

  // ---- Add-form state (kept local — VPNs are saved as soon as the row
  // is submitted, no batch with the parent form) ----------------------
  const [draftPeerId, setDraftPeerId] = useState<string>("");
  const [draftThisIp, setDraftThisIp] = useState<string>("");
  const [draftPeerIp, setDraftPeerIp] = useState<string>("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const resetDraft = () => {
    setDraftPeerId("");
    setDraftThisIp("");
    setDraftPeerIp("");
    setErrorMsg(null);
  };

  const createMutation = useMutation({
    meta: { errorToast: false }, // shown in the row, next to its endpoints (#287)
    mutationFn: createSiteVpn,
    onSuccess: () => {
      invalidateSiteVpns(queryClient);
      resetDraft();
    },
    onError: (err: Error) => setErrorMsg(err.message),
  });

  const onAdd = () => {
    setErrorMsg(null);
    if (!draftPeerId) {
      setErrorMsg(t("vpn.pickPeer"));
      return;
    }
    if (!draftThisIp.trim() || !draftPeerIp.trim()) {
      setErrorMsg(t("vpn.bothEndpoints"));
      return;
    }
    createMutation.mutate({
      site_a_id: siteId,
      site_b_id: draftPeerId,
      ip_a: draftThisIp.trim(),
      ip_b: draftPeerIp.trim(),
    });
  };

  // Kept to one site (#742): there is no other end they could give it.
  if (limited && otherSites.length === 0) return null;

  return (
    <>
      {/* Add new tunnel — same pill shape as an existing tunnel row, but
          dashed to flag "draft" state. Field order mirrors how the saved
          row reads: thisIp ↔ peer · peerIp, then the Add icon button.
          Hidden entirely in a read-only (viewer) scope. */}
      {canWrite && (
        <div className="flex flex-col gap-2 rounded-xl border border-dashed border-foreground/[0.15] bg-foreground/[0.02] p-2 sm:flex-row sm:items-center sm:gap-2 sm:px-2 sm:py-1.5">
          <div className="flex min-w-0 flex-col gap-2 sm:flex-1 sm:flex-row sm:items-center sm:gap-1.5">
            <TextInput
              aria-label={t("vpn.thisEndpoint")}
              placeholder={t("vpn.thisPlaceholder")}
              value={draftThisIp}
              onChange={(e) => setDraftThisIp(e.target.value)}
              className="min-w-0 sm:w-auto sm:flex-1"
              inputClassName={cn(compactInputClass, "font-mono placeholder:font-sans")}
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck="false"
              isDisabled={otherSites.length === 0}
            />
            <ArrowLeftRight size={11} aria-hidden className="hidden shrink-0 text-default-400 sm:block" />
            <ComboBoxInput<Site>
              aria-label={t("vpn.peerSite")}
              placeholder={t("vpn.peerSite")}
              items={otherSites}
              getKey={(s) => s.id}
              getLabel={(s) => s.name}
              getDescription={(s) => siteSub(s, addressOf(s.id))}
              selectedKey={draftPeerId || null}
              onSelectionChange={(key) => setDraftPeerId(key ?? "")}
              className="min-w-0 sm:w-auto sm:flex-1"
              inputClassName={cn(compactInputClass, "w-full")}
              isDisabled={otherSites.length === 0}
            />
            <span aria-hidden className="hidden shrink-0 text-xs text-default-400 sm:inline">·</span>
            <TextInput
              aria-label={t("vpn.peerEndpoint")}
              placeholder={t("vpn.peerPlaceholder")}
              value={draftPeerIp}
              onChange={(e) => setDraftPeerIp(e.target.value)}
              className="min-w-0 sm:w-auto sm:flex-1"
              inputClassName={cn(compactInputClass, "font-mono placeholder:font-sans")}
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck="false"
              isDisabled={otherSites.length === 0}
            />
          </div>
          {/* A labelled button on a phone, the round "+" in the line. */}
          <Tooltip content={t("vpn.addTunnel")} className="shrink-0 max-sm:w-full">
            <Button
              size="sm"
              variant="ghost"
              className="shrink-0 text-primary max-sm:w-full sm:!h-7 sm:!w-7 sm:!min-w-0 sm:!rounded-full sm:!px-0"
              onPress={onAdd}
              isLoading={createMutation.isPending}
              isDisabled={otherSites.length === 0}
              aria-label={t("vpn.addTunnel")}
              startContent={<Plus size={14} />}
            >
              <span className="sm:hidden">{t("vpn.addTunnel")}</span>
            </Button>
          </Tooltip>
        </div>
      )}

      {errorMsg && (
        <div className="text-[11px] text-danger px-1">{errorMsg}</div>
      )}
      {otherSites.length === 0 && (
        <div className="text-[11px] text-default-400 px-1">
          {t("vpn.needOtherSite")}
        </div>
      )}
    </>
  );
}
