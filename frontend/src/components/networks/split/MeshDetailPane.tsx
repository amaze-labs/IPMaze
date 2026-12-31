import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Pencil, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { Network, NetworkAddress, Overlay, Site } from "@/api/schemas";
import { listMeshSites } from "@/api/endpoints/overlays";
import { Chip } from "@/components/common/Chip";
import { CopyableValue } from "@/components/common/CopyableValue";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Timestamps } from "@/components/common/Timestamps";
import { MentionsSection } from "@/components/pages/MentionsSection";
import { detailTitle, eyebrow, tableHead } from "@/components/common/Section";
import { SyncGlyph } from "@/components/hosts/parts/HostBits";
import { MeshEntries, MeshRouters } from "@/components/sites/detail/SiteLinksSection";
import { Button } from "@/components/ui/Button";
import { locale } from "@/i18n";
import { siteLabel } from "@/lib/siteEmoji";

import { topologyLabel } from "@/components/networks/MeshTopologySelect";

import AddressMap from "./AddressMap";
import { MeshMembersSection, MeshRoutesSection } from "./MeshSections";
import AddressTable from "./AddressTable";
import { useAddressBlock } from "./useAddressBlock";

export interface MeshDetailPaneProps {
  /** The mesh range (`kind: "mesh"`). */
  network: Network;
  /** Its owning overlay; undefined while the overlays load. */
  owner?: Overlay;
  sites: Site[];
  addresses: NetworkAddress[];
  addressesLoading: boolean;
  highlightIp: string | null;
  onHighlight: (ip: string | null) => void;
  /** The mesh itself, which belongs to the whole workspace. */
  canEdit: boolean;
  /** What is on it: members, routes, addresses. */
  canWrite: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onBack: () => void;
}

/**
 * A mesh VPN shown whole (#343), in place of the network detail when the
 * selected network is a mesh range: the mesh (name, technology, range,
 * description), every site on it with its routing peers and what it
 * exposes (`GET /api/overlays/{id}/sites`), its members and routes
 * (#401), then the range's addresses.
 * No utilization or facts: a mesh counts in no site's numbers. Edit and
 * Delete exist only for a manual mesh; an integration's reads `SyncGlyph`.
 */
export default function MeshDetailPane(props: MeshDetailPaneProps) {
  // Keyed: block, Show free and the scroll start fresh per mesh.
  return <MeshDetail key={props.network.id} {...props} />;
}

function MeshDetail({
  network,
  owner,
  sites,
  addresses,
  addressesLoading,
  highlightIp,
  onHighlight,
  canEdit,
  canWrite,
  onEdit,
  onDelete,
  onBack,
}: MeshDetailPaneProps) {
  const { t } = useTranslation(["networks", "sites", "common"]);
  const [shownBlock, setBlock] = useAddressBlock(network.subnet, addresses, highlightIp);
  const [showFree, setShowFree] = useState(false);
  const headRef = useRef<HTMLDivElement>(null);
  const [headHeight, setHeadHeight] = useState(0);
  useLayoutEffect(() => {
    const el = headRef.current;
    if (!el) return;
    const update = () => setHeadHeight(el.offsetHeight);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Under ["overlays"], so every mesh write (invalidateMeshes) refreshes it.
  const sitesQ = useQuery({
    queryKey: ["overlays", owner?.id ?? null, "sites"],
    queryFn: () => listMeshSites(owner!.id),
    enabled: !!owner,
  });
  const siteById = useMemo(() => new Map(sites.map((s) => [s.id, s])), [sites]);
  const parts = useMemo(
    () =>
      [...(sitesQ.data ?? [])].sort((a, b) =>
        (siteById.get(a.site_id)?.name ?? "").localeCompare(siteById.get(b.site_id)?.name ?? "", locale(), {
          numeric: true,
        })
      ),
    [sitesQ.data, siteById]
  );

  const manual = !!owner && !owner.external_source;
  const description = owner?.description?.trim();

  return (
    <div
      className="flex-1 min-w-0 min-h-0 h-full overflow-y-auto"
      style={{ "--detail-head": `${headHeight}px` } as CSSProperties}
    >
      <div
        ref={headRef}
        className="sticky top-0 z-10 bg-background/80 backdrop-blur-xl border-b border-foreground/[0.06] px-4 md:px-6 py-4"
      >
        <div className="flex items-start gap-3 flex-wrap">
          <Button variant="ghost" isIconOnly size="sm" aria-label={t("detail.back")} className="lg:hidden shrink-0" onPress={onBack}>
            <ArrowLeft size={18} />
          </Button>

          <div className="min-w-48 flex-1">
            <h2 className={`flex items-center gap-2 ${detailTitle}`}>
              <span className="min-w-0 break-all">{owner?.name ?? network.subnet}</span>
              {owner?.external_source && <SyncGlyph source={owner.external_source} />}
            </h2>
            <div className="mt-1.5 flex items-center gap-2 flex-wrap text-[13px] text-default-400">
              {/* Display only: the provider is a free string, nothing branches on it. */}
              {owner && <Chip tone="muted">{owner.provider}</Chip>}
              {owner && <Chip tone="muted">{topologyLabel(owner.topology)}</Chip>}
              <CopyableValue
                value={network.subnet}
                kind="CIDR"
                className="font-mono tabular-nums text-foreground hover:text-foreground"
              />
              {description ? (
                <span className="text-foreground font-medium">{description}</span>
              ) : (
                <span className="italic">{t("noDescription")}</span>
              )}
            </div>
          </div>

          {manual && (
            <div className="flex gap-1.5 shrink-0 ml-auto">
              <ReadOnlyTooltip show={!canEdit} whole>
                <Button variant="outline" size="sm" isDisabled={!canEdit} onPress={onEdit} startContent={<Pencil size={13} />}>
                  {t("meshPane.edit")}
                </Button>
              </ReadOnlyTooltip>
              <ReadOnlyTooltip show={!canEdit} whole>
                <Button variant="danger-soft" size="sm" isDisabled={!canEdit} onPress={onDelete} startContent={<Trash2 size={13} />}>
                  {t("common:actions.delete")}
                </Button>
              </ReadOnlyTooltip>
            </div>
          )}
        </div>
      </div>

      {/* Sites: one block per site on the mesh. */}
      <section className="@container px-4 md:px-6 py-5 border-b border-foreground/[0.06]">
        <div className="mb-3 flex items-center gap-2">
          <h3 className={eyebrow}>{t("meshPane.sites")}</h3>
          {sitesQ.isSuccess && (
            <span className="ml-auto font-mono text-xs tabular-nums text-default-400">{parts.length}</span>
          )}
        </div>
        {sitesQ.isLoading || !owner ? (
          <p className="text-xs text-default-400">{t("meshPane.loadingSites")}</p>
        ) : parts.length === 0 ? (
          <p className="text-xs text-default-400">{t("meshPane.noSites")}</p>
        ) : (
          <ul className="grid gap-2.5 @2xl:grid-cols-2">
            {parts.map((part) => {
              const site = siteById.get(part.site_id);
              return (
                <li
                  key={part.site_id}
                  className="min-w-0 rounded-xl border border-foreground/[0.06] bg-content1 px-3 py-2.5 text-xs"
                >
                  <Link
                    to={`/sites/${part.site_id}`}
                    className="mb-2 inline-block text-sm font-medium text-link hover:underline underline-offset-2"
                  >
                    {site ? siteLabel(site) : t("sites:links.unknownSite")}
                  </Link>
                  <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5">
                    <Field label={t("sites:mesh.routersLabel")}>
                      <MeshRouters mesh={part} />
                    </Field>
                    <Field label={t("sites:mesh.exposedLabel")}>
                      <MeshEntries mesh={part} />
                    </Field>
                  </dl>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Its nodes and routes (#401): edited here on a manual mesh. */}
      {owner && <MeshMembersSection overlay={owner} network={network} addresses={addresses} canWrite={canWrite} />}
      {owner && <MeshRoutesSection overlay={owner} sites={sites} canWrite={canWrite} />}

      {/* The range's addresses: the map draws nothing above a /16. */}
      <section className="px-4 md:px-6 py-5 border-b border-foreground/[0.06]">
        <AddressMap
          network={network}
          addresses={addresses}
          highlightIp={highlightIp}
          onHighlight={onHighlight}
          block={shownBlock}
          onBlockChange={setBlock}
          canWrite={canWrite}
          addressesLoading={addressesLoading}
        />
      </section>

      <section className="border-b border-foreground/[0.06]">
        <AddressTable
          network={network}
          addresses={addresses}
          highlightIp={highlightIp}
          showFree={showFree}
          onShowFreeChange={setShowFree}
          block={shownBlock}
          loading={addressesLoading}
        />
      </section>

      <MentionsSection plain link={{ kind: "network", id: network.id }} className="border-b border-foreground/[0.06] px-4 py-5 md:px-6" />

      <Timestamps id={network.id} created={network.created_at} updated={network.updated_at} className="px-4 pb-8 pt-5 md:px-6" />
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className={`pt-0.5 ${tableHead}`}>{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}
