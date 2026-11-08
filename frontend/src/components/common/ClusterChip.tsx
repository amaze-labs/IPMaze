import { clusterColor } from "@/lib/clusterColor";
import { Chip } from "./Chip";

/** What lets a cluster chip stop at its container (#341): a chip is
 *  `shrink-0` and never wraps, so a long name would run over the next
 *  column. The name goes in an inner `truncate` span. */
export const CLUSTER_CHIP_FIT = "min-w-0 max-w-full shrink";

/** Border-only cluster chip, coloured from the cluster id. Shared by the
 *  networks address table / map and the hosts list. A name too long for
 *  its container ends in an ellipsis; the native title gives it whole. */
export function ClusterChip({ cluster }: { cluster: { id: string; name: string } }) {
  return (
    <Chip uppercase tone={clusterColor(cluster.id)} className={CLUSTER_CHIP_FIT} title={cluster.name}>
      <span className="truncate">{cluster.name}</span>
    </Chip>
  );
}
