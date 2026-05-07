import { Host, Label } from "@/api/schemas";
import { HostCard } from "./HostCard";

interface HostsGridProps {
  hosts: Host[];
  labels: Label[];
  onEdit: (host: Host) => void;
}

export function HostsGrid({ hosts, labels, onEdit }: HostsGridProps) {
  const labelsById = new Map(labels.map((l) => [l.id, l]));

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-5">
      {hosts.map((host, i) => (
        <HostCard
          key={host.id}
          host={host}
          label={host.label_id ? labelsById.get(host.label_id) : undefined}
          onEdit={onEdit}
          index={i}
        />
      ))}
    </div>
  );
}
