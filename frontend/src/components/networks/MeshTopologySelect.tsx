import { useTranslation } from "react-i18next";

import i18n from "@/i18n";

import { OVERLAY_TOPOLOGIES, type OverlayTopology } from "@/api/schemas";
import { SelectInput, SelectItem } from "@/components/ui/fields";

/**
 * How a mesh is laid out (#401): peers reaching each other directly, or
 * through a hub. A recorded fact, shown as a chip on the mesh: nothing is
 * drawn differently by it yet.
 */
export function MeshTopologySelect({ value, onChange }: { value: OverlayTopology; onChange(v: OverlayTopology): void }) {
  const { t } = useTranslation("sites");
  return (
    <SelectInput
      label={t("mesh.topology.label")}
      value={value}
      onChange={(k) => k != null && onChange(String(k) as OverlayTopology)}
    >
      {OVERLAY_TOPOLOGIES.map((topo) => (
        <SelectItem key={topo} id={topo} textValue={t(`mesh.topology.${topo}`)} description={t(`mesh.topology.${topo}Hint`)} />
      ))}
    </SelectInput>
  );
}

/** The topology's short name ("Hub and spoke"); unknown values as stored. */
export function topologyLabel(topology: string): string {
  return (OVERLAY_TOPOLOGIES as readonly string[]).includes(topology)
    ? i18n.t(`sites:mesh.topology.${topology as OverlayTopology}`)
    : topology;
}
