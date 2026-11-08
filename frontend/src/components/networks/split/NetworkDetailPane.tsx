import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, MapPin, Network as NetworkIcon, Pencil, Trash2, Wifi as WifiIcon } from "lucide-react";

import type { Network, NetworkAddress, NetworkUsage, Site, Wifi } from "@/api/schemas";
import { CopyableValue } from "@/components/common/CopyableValue";
import { EmptyState } from "@/components/common/EmptyState";
import { NotFound } from "@/components/common/NotFound";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Timestamps } from "@/components/common/Timestamps";
import { Button } from "@/components/ui/Button";
import { ipInCidr } from "@/lib/ip";
import { blockCount, blockIndexOf } from "@/lib/ipSearch";
import { useTranslation } from "react-i18next";

import AddressMap from "./AddressMap";
import AddressTable from "./AddressTable";
import FactTiles from "./FactTiles";
import UtilizationCard, { UtilizationCardSkeleton } from "./UtilizationCard";
import { detailTitle } from "@/components/common/Section";

export interface NetworkDetailPaneProps {
  network: Network | null;         // null ⇒ empty state
  notFound?: boolean;              // deep link outside scope
  site?: Site;
  wifi?: Wifi;
  usage?: NetworkUsage;
  addresses: NetworkAddress[];
  addressesLoading: boolean;
  advertised: boolean;
  overlay: boolean;
  highlightIp: string | null;      // from search or a map click
  onHighlight: (ip: string | null) => void;
  aggregate?: { networks: number; sites: number; percent: number }; // for the empty state; undefined until known
  canWrite: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onAddHostAt: (ip: string | null) => void;
  onBack: () => void;              // phone back arrow
}

const ROOT = "flex-1 min-w-0 min-h-0 h-full overflow-y-auto";

export default function NetworkDetailPane(props: NetworkDetailPaneProps) {
  const { network, notFound, aggregate, onBack } = props;
  const { t } = useTranslation(["networks", "common"]);

  if (notFound) {
    return (
      <div className={`${ROOT} flex flex-col`}>
        <NotFound
          icon={<NetworkIcon size={24} />}
          what={t("common:fields.network")}
          back={{ onClick: onBack, label: t("common:entities.networks") }}
        />
      </div>
    );
  }

  if (!network) {
    const n = aggregate?.networks ?? 0;
    const s = aggregate?.sites ?? 0;
    return (
      <div className={`${ROOT} flex flex-col`}>
        <EmptyState
          icon={<NetworkIcon size={24} />}
          title={t("detail.select")}
          description={
            aggregate
              ? t("detail.summary", {
                  networks: t("common:counts.networks", { count: n }),
                  sites: t("common:counts.sites", { count: s }),
                  percent: aggregate.percent,
                })
              : undefined
          }
        />
      </div>
    );
  }

  // Keyed by network: block, Show free and the pane's scroll position all
  // start fresh when the selection changes.
  return <NetworkDetail key={network.id} {...props} network={network} />;
}

/** The /24 block `ip` falls in, or null when it is outside the subnet (or
 *  the subnet has no blocks: IPv6). */
export function blockOfIp(ip: string | null, subnet: string): number | null {
  if (!ip || blockCount(subnet) === 0 || !ipInCidr(ip, subnet)) return null;
  return blockIndexOf(ip, subnet);
}

function NetworkDetail({
  network,
  site,
  wifi,
  usage,
  addresses,
  addressesLoading,
  advertised,
  overlay,
  highlightIp,
  onHighlight,
  canWrite,
  onEdit,
  onDelete,
  onAddHostAt,
  onBack,
}: NetworkDetailPaneProps & { network: Network }) {
  const { t } = useTranslation(["networks", "common"]);
  const [block, setBlock] = useState(
    () => blockOfIp(highlightIp ?? network.subnet.split("/")[0], network.subnet) ?? 0
  );
  const [showFree, setShowFree] = useState(false);

  // A highlight in another block (search hit, deep link) switches the block
  // first. Adjusted during render, React's pattern for state derived from a prop.
  const [prevHighlight, setPrevHighlight] = useState(highlightIp);
  if (prevHighlight !== highlightIp) {
    setPrevHighlight(highlightIp);
    const b = blockOfIp(highlightIp, network.subnet);
    if (b !== null && b !== block) setBlock(b);
  }
  // Clamped once for both map and table: a prefix edit on the same network id
  // can leave `block` past the new last block.
  const shownBlock = Math.min(block, Math.max(0, blockCount(network.subnet) - 1));

  // Publish the sticky strip's height so the table header can stick under it.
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

  const gatewayRow = addresses.find((a) => a.gateway);

  return (
    <div className={ROOT} style={{ "--detail-head": `${headHeight}px` } as CSSProperties}>
      {/* 1. Header strip */}
      <div
        ref={headRef}
        className="sticky top-0 z-10 bg-background/80 backdrop-blur-xl border-b border-foreground/[0.06] px-4 md:px-6 py-4"
      >
        <div className="flex items-start gap-3 flex-wrap">
          <Button
            variant="ghost"
            isIconOnly
            size="sm"
            aria-label={t("detail.back")}
            className="md:hidden shrink-0"
            onPress={onBack}
          >
            <ArrowLeft size={18} />
          </Button>

          {/* A floor on the title's width: below it the actions wrap to
              their own line instead of squeezing the subnet to "1…" on a
              phone. */}
          <div className="min-w-48 flex-1">
            {/* The selected item's heading (the page's h1 is the list pane's). */}
            {/* The subnet copies itself, glyph after it (#205). */}
            <h2 className={`tabular-nums ${detailTitle}`}>
              <CopyableValue value={network.subnet} kind="CIDR" glyphSize={15} className="hover:text-foreground" />
            </h2>
            <div className="mt-1.5 flex items-center gap-2 flex-wrap text-[13px] text-default-400">
              {network.description ? (
                <span className="text-foreground font-medium">{network.description}</span>
              ) : (
                <span className="italic">{t("noDescription")}</span>
              )}
              {network.vlan != null && (
                <span className="font-mono tabular-nums text-[11px] px-1.5 rounded-md border border-foreground/[0.08] leading-[18px]">
                  {t("vlan", { vlan: network.vlan })}
                </span>
              )}
              {site && (
                <Link
                  to={`/sites/${site.id}`}
                  className="inline-flex items-center gap-1 hover:text-foreground transition-colors"
                >
                  <MapPin size={13} />
                  {site.name}
                </Link>
              )}
              {overlay && <Pill className="border-secondary/40 text-secondary">{t("pills.overlay")}</Pill>}
              {advertised && <Pill className="border-primary/40 text-primary">{t("pills.advertised")}</Pill>}
              {wifi && (
                <Link to="/wifis" className="inline-flex items-center gap-1 hover:text-foreground transition-colors">
                  <WifiIcon size={13} />
                  {wifi.ssid}
                </Link>
              )}
              {network.external_source && (
                <Pill className="border-foreground/[0.1] bg-foreground/[0.04] text-default-500">
                  {t("detail.mirroredBy", { source: network.external_source })}
                </Pill>
              )}
            </div>
          </div>

          <div className="flex gap-1.5 shrink-0 ml-auto">
            <ReadOnlyTooltip show={!canWrite}>
              <Button variant="outline" size="sm" isDisabled={!canWrite} onPress={onEdit} startContent={<Pencil size={13} />}>
                {t("common:actions.edit")}
              </Button>
            </ReadOnlyTooltip>
            <ReadOnlyTooltip show={!canWrite}>
              <Button
                variant="danger-soft"
                size="sm"
                isDisabled={!canWrite}
                onPress={onDelete}
                startContent={<Trash2 size={13} />}
              >
                {t("common:actions.delete")}
              </Button>
            </ReadOnlyTooltip>
          </div>
        </div>
      </div>

      {/* 2. Utilization */}
      <section className="px-4 md:px-6 py-5 border-b border-foreground/[0.06]">
        {usage ? (
          <UtilizationCard usage={usage} onAddHostAt={onAddHostAt} canWrite={canWrite} />
        ) : (
          <UtilizationCardSkeleton />
        )}
      </section>

      {/* 3. Facts */}
      <section className="px-4 md:px-6 py-4 border-b border-foreground/[0.06]">
        <FactTiles network={network} gatewayRow={gatewayRow} usage={usage} />
      </section>

      {/* 4. Address map + readout */}
      <section className="px-4 md:px-6 py-5 border-b border-foreground/[0.06]">
        <AddressMap
          network={network}
          addresses={addresses}
          highlightIp={highlightIp}
          onHighlight={onHighlight}
          block={shownBlock}
          onBlockChange={setBlock}
          onAddHostAt={onAddHostAt}
          canWrite={canWrite}
          addressesLoading={addressesLoading}
        />
      </section>

      {/* 5. Addresses */}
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

      {/* 6. Metadata */}
      <Timestamps id={network.id} created={network.created_at} updated={network.updated_at} className="px-4 pb-8 pt-5 md:px-6" />
    </div>
  );
}

function Pill({ className, children }: { className: string; children: string | string[] }) {
  return (
    <span className={`inline-flex items-center text-[11px] leading-[18px] px-1.5 rounded-md border ${className}`}>
      {children}
    </span>
  );
}
