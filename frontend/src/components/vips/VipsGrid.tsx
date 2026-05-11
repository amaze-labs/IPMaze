import { useMemo } from "react";

import { Network, Vip } from "@/api/schemas";
import { VipCard } from "./VipCard";

interface VipsGridProps {
  vips: Vip[];
  networks: Network[];
  onEdit: (vip: Vip) => void;
}

export function VipsGrid({ vips, networks, onEdit }: VipsGridProps) {
  const networksById = useMemo(
    () => new Map(networks.map((n) => [n.id, n])),
    [networks]
  );

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-5">
      {vips.map((vip, i) => (
        <VipCard
          key={vip.id}
          vip={vip}
          network={networksById.get(vip.network_id)}
          onEdit={onEdit}
          index={i}
        />
      ))}
    </div>
  );
}
