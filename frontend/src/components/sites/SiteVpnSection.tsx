import { useMemo, useState } from "react";
import { Button, Input, Select, SelectItem } from "@heroui/react";
import { Plus, Trash2, ArrowLeftRight } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Site, SiteVpn } from "@/api/schemas";
import {
  createSiteVpn,
  deleteSiteVpn,
  listSiteVpns,
  updateSiteVpn,
} from "@/api/endpoints/siteVpns";
import { listSites } from "@/api/endpoints/sites";

interface SiteVpnSectionProps {
  /** The site we are viewing — used to pick the "this side" of every tunnel. */
  siteId: string;
}

const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium pl-1 mb-1.5";

// Compact in-row inputs styled to blend with the pill container — no
// borders, transparent background, subtle hover/focus tint. They make
// the add-form visually match an existing tunnel row.
const compactInputClassNames = {
  base: "!w-auto",
  inputWrapper:
    "!bg-transparent !shadow-none border-0 !min-h-0 h-7 px-1.5 data-[hover=true]:!bg-foreground/[0.04] group-data-[focus=true]:!bg-foreground/[0.05] data-[focus-visible=true]:!ring-0",
  input:
    "text-xs font-mono placeholder:text-default-500 placeholder:font-sans",
};

const compactSelectClassNames = {
  base: "!w-auto",
  trigger:
    "!bg-transparent !shadow-none border-0 !min-h-0 h-7 px-1.5 data-[hover=true]:!bg-foreground/[0.04] data-[open=true]:!bg-foreground/[0.05]",
  value: "text-xs",
};

/**
 * Render and manage all site-to-site VPNs that touch a given site.
 *
 * VPN records are SYMMETRIC: a single row stores both endpoints. From
 * the perspective of `siteId` we always show this side first (peer
 * site, this IP, peer IP), regardless of whether `siteId` is stored as
 * site_a or site_b in the record. The "swap" button flips the A/B
 * roles in the underlying record so users can correct accidental
 * inversions without re-creating the tunnel.
 */
export function SiteVpnSection({ siteId }: SiteVpnSectionProps) {
  const queryClient = useQueryClient();

  const vpnsQuery = useQuery({
    queryKey: ["site-vpns", siteId],
    queryFn: () => listSiteVpns(siteId),
  });
  const sitesQuery = useQuery({
    queryKey: ["sites"],
    queryFn: listSites,
  });

  const sites = sitesQuery.data ?? [];
  const vpns = vpnsQuery.data ?? [];

  const siteById = useMemo(() => {
    const m = new Map<string, Site>();
    for (const s of sites) m.set(s.id, s);
    return m;
  }, [sites]);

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
    mutationFn: createSiteVpn,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["site-vpns"] });
      resetDraft();
    },
    onError: (err: Error) => setErrorMsg(err.message),
  });

  const deleteMutation = useMutation({
    mutationFn: deleteSiteVpn,
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ["site-vpns"] }),
  });

  const swapMutation = useMutation({
    mutationFn: (vpn: SiteVpn) =>
      updateSiteVpn(vpn.id, {
        site_a_id: vpn.site_b_id,
        site_b_id: vpn.site_a_id,
        ip_a: vpn.ip_b,
        ip_b: vpn.ip_a,
      }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ["site-vpns"] }),
  });

  const onAdd = () => {
    setErrorMsg(null);
    if (!draftPeerId) {
      setErrorMsg("Pick a peer site");
      return;
    }
    if (!draftThisIp.trim() || !draftPeerIp.trim()) {
      setErrorMsg("Both endpoints are required");
      return;
    }
    createMutation.mutate({
      site_a_id: siteId,
      site_b_id: draftPeerId,
      ip_a: draftThisIp.trim(),
      ip_b: draftPeerIp.trim(),
    });
  };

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
                <Button
                  isIconOnly
                  size="sm"
                  variant="light"
                  className="!rounded-full !w-7 !h-7 !min-w-0"
                  onPress={() => swapMutation.mutate(vpn)}
                  isLoading={
                    swapMutation.isPending && swapMutation.variables?.id === vpn.id
                  }
                  title="Swap sides"
                >
                  <ArrowLeftRight size={13} className="text-default-400" />
                </Button>
                <Button
                  isIconOnly
                  size="sm"
                  variant="light"
                  color="danger"
                  className="!rounded-full !w-7 !h-7 !min-w-0"
                  onPress={() => deleteMutation.mutate(vpn.id)}
                  isLoading={
                    deleteMutation.isPending &&
                    deleteMutation.variables === vpn.id
                  }
                  title="Remove tunnel"
                >
                  <Trash2 size={13} />
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      {/* Add new tunnel — same pill shape as an existing tunnel row, but
          dashed to flag "draft" state. Field order mirrors how the saved
          row reads: thisIp ↔ peer · peerIp, then the Add icon button. */}
      <div className="flex items-center gap-2 rounded-xl bg-foreground/[0.02] border border-dashed border-foreground/[0.15] px-2 py-1.5">
        <div className="flex-1 min-w-0 flex items-center gap-1.5">
          <Input
            aria-label="This site endpoint"
            placeholder="This IP / FQDN"
            value={draftThisIp}
            onChange={(e) => setDraftThisIp(e.target.value)}
            variant="flat"
            radius="md"
            size="sm"
            classNames={compactInputClassNames}
            className="flex-1 min-w-0"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            isDisabled={otherSites.length === 0}
          />
          <ArrowLeftRight
            size={11}
            className="text-default-400 shrink-0"
          />
          <Select
            aria-label="Peer site"
            placeholder="Peer site"
            selectedKeys={draftPeerId ? [draftPeerId] : []}
            onSelectionChange={(keys) => {
              const k = Array.from(keys)[0] as string | undefined;
              setDraftPeerId(k ?? "");
            }}
            variant="flat"
            radius="md"
            size="sm"
            classNames={compactSelectClassNames}
            className="flex-1 min-w-0"
            isDisabled={otherSites.length === 0}
          >
            {otherSites.map((s) => (
              <SelectItem key={s.id}>{s.name}</SelectItem>
            ))}
          </Select>
          <span className="text-default-400 shrink-0 text-xs">·</span>
          <Input
            aria-label="Peer site endpoint"
            placeholder="Peer IP / FQDN"
            value={draftPeerIp}
            onChange={(e) => setDraftPeerIp(e.target.value)}
            variant="flat"
            radius="md"
            size="sm"
            classNames={compactInputClassNames}
            className="flex-1 min-w-0"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            isDisabled={otherSites.length === 0}
          />
        </div>
        <Button
          isIconOnly
          size="sm"
          variant="light"
          color="primary"
          className="!rounded-full !w-7 !h-7 !min-w-0 shrink-0"
          onPress={onAdd}
          isLoading={createMutation.isPending}
          isDisabled={otherSites.length === 0}
          title="Add tunnel"
        >
          <Plus size={14} />
        </Button>
      </div>

      {errorMsg && (
        <div className="text-[11px] text-danger px-1">{errorMsg}</div>
      )}
      {otherSites.length === 0 && (
        <div className="text-[11px] text-default-400 px-1">
          Create at least one other site to add a tunnel.
        </div>
      )}
    </div>
  );
}
