import { useMemo } from "react";

import { Host, Label } from "@/api/schemas";
import { LabelCard } from "./LabelCard";

interface LabelsGridProps {
  labels: Label[];
  hosts: Host[];
  onEdit: (label: Label) => void;
}

export function LabelsGrid({ labels, hosts, onEdit }: LabelsGridProps) {
  const hostCountByLabel = useMemo(() => {
    const m = new Map<string, number>();
    for (const host of hosts) {
      for (const labelId of host.label_ids) {
        m.set(labelId, (m.get(labelId) ?? 0) + 1);
      }
    }
    return m;
  }, [hosts]);

  return (
    <div className="grid grid-cols-1 sm:grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3">
      {labels.map((label, i) => (
        <LabelCard
          key={label.id}
          label={label}
          hostCount={hostCountByLabel.get(label.id) ?? 0}
          onEdit={onEdit}
          index={i}
        />
      ))}
    </div>
  );
}
