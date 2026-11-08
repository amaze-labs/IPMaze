import type { Ref } from "react";
import { Waypoints } from "lucide-react";

import type { Network, Overlay } from "@/api/schemas";
import { Chip } from "@/components/common/Chip";
import { SyncGlyph } from "@/components/hosts/parts/HostBits";
import { cn } from "@/lib/utils";

export interface MeshListRowProps {
  network: Network;
  /** The overlay owning the range; undefined while the overlays load. */
  owner?: Overlay;
  selected: boolean;
  tabStop?: boolean;
  onSelect: () => void;
  ref?: Ref<HTMLButtonElement>;
}

/**
 * One mesh VPN's range in the list pane's Mesh group (#343): `name · range
 * · provider`, with `SyncGlyph` when an integration mirrors it. No usage
 * bar and no quick actions: a mesh counts in no site's numbers, and its
 * peers are added from a site's Links section.
 */
export function MeshListRow({ network, owner, selected, tabStop = false, onSelect, ref }: MeshListRowProps) {
  return (
    <div className="group relative mr-2">
      <button
        ref={ref}
        type="button"
        role="option"
        aria-selected={selected}
        tabIndex={tabStop ? 0 : -1}
        data-network-id={network.id}
        onClick={onSelect}
        className={cn(
          "flex w-full scroll-mt-10 items-center gap-1.5 rounded-r-medium border-l-2 py-2 pl-4 pr-3 text-left transition-colors",
          "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary/50",
          selected ? "border-primary bg-primary/[0.06]" : "border-transparent hover:bg-foreground/[0.04]"
        )}
      >
        <Waypoints size={13} aria-hidden className="shrink-0 text-default-400" />
        <span className="min-w-0 truncate font-mono text-[13px] font-medium tracking-tight text-foreground">
          {owner?.name ?? network.subnet}
        </span>
        {owner?.external_source && <SyncGlyph source={owner.external_source} />}
        {owner && (
          <>
            <span aria-hidden className="text-default-400">·</span>
            <span className="shrink-0 font-mono text-xs tabular-nums text-default-500">{network.subnet}</span>
          </>
        )}
        {/* Display only: the provider is a free string, nothing branches on it. */}
        {owner && (
          <Chip tone="muted" className="ml-auto max-w-[8rem] shrink-0 truncate">
            {owner.provider}
          </Chip>
        )}
      </button>
    </div>
  );
}
