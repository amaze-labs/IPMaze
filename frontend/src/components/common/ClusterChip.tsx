import { clusterColor } from "@/lib/clusterColor";
import { Chip } from "./Chip";

/** Border-only cluster chip, coloured from the cluster id. Shared by the
 *  networks address table / map and the hosts list. */
export function ClusterChip({ cluster }: { cluster: { id: string; name: string } }) {
  return (
    <Chip uppercase tone={clusterColor(cluster.id)}>
      {cluster.name}
    </Chip>
  );
}
