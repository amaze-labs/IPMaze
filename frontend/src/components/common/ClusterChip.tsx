import { clusterColor } from "@/lib/clusterColor";

/** Border-only cluster chip, coloured from the cluster id. Shared by the
 *  networks address table / map and the hosts list. */
export function ClusterChip({ cluster }: { cluster: { id: string; name: string } }) {
  const color = clusterColor(cluster.id);
  return (
    <span
      className="inline-flex items-center h-5 px-2 rounded-full border text-[9px] uppercase tracking-wider font-medium whitespace-nowrap"
      style={{ borderColor: color.borderColor, color: color.color }}
    >
      {cluster.name}
    </span>
  );
}
