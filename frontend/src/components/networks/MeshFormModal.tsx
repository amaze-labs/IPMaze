import { Waypoints } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import type { Overlay, OverlayTopology } from "@/api/schemas";
import { updateOverlay, type OverlayUpdate } from "@/api/endpoints/overlays";
import { chipClass } from "@/components/common/Chip";
import { MeshTopologySelect } from "@/components/networks/MeshTopologySelect";
import { invalidateMeshes } from "@/components/sites/MeshJoinModal";
import { isTechnology, TECHNOLOGIES } from "@/lib/meshTechnologies";
import { Button } from "@/components/ui/Button";
import { TextAreaInput, TextInput } from "@/components/ui/fields";
import { Modal, ModalBody, ModalError, ModalFooter, ModalHeader, ModalSection } from "@/components/ui/Modal";
import { parseSubnet } from "@/lib/subnet";

export interface MeshFormModalProps {
  /** A manual mesh (no `external_source`): an integration's is read-only. */
  overlay: Overlay | null;
  isOpen: boolean;
  onClose(): void;
}

/**
 * Edit a mesh VPN from the Networks page (#343): its name, technology,
 * topology (#401), range and description. Only what changed is sent; moving the range is
 * refused (409, a toast) when an address on it would fall outside. No
 * Delete here: the mesh pane carries it.
 */
export function MeshFormModal({ overlay, isOpen, onClose }: MeshFormModalProps) {
  const { t } = useTranslation(["networks", "sites", "common"]);
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [provider, setProvider] = useState("");
  const [range, setRange] = useState("");
  const [topology, setTopology] = useState<OverlayTopology>("mesh");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);

  // Seeded on open only: a refetched overlay must not reset the form.
  const wasOpen = useRef(false);
  useEffect(() => {
    const opening = isOpen && !wasOpen.current;
    wasOpen.current = isOpen;
    if (!opening || !overlay) return;
    setName(overlay.name);
    setProvider(overlay.provider);
    setRange(overlay.subnet ?? "");
    setTopology(overlay.topology === "hub_spoke" ? "hub_spoke" : "mesh");
    setDescription(overlay.description ?? "");
    setError(null);
  }, [isOpen, overlay]);

  const save = useMutation({
    mutationFn: (body: OverlayUpdate) => updateOverlay(overlay!.id, body),
    onSuccess: () => {
      invalidateMeshes(queryClient);
      onClose();
    },
  });

  const onSave = () => {
    if (!overlay) return;
    setError(null);
    const n = name.trim();
    const p = provider.trim();
    const r = range.trim();
    const d = description.trim();
    if (!n) return setError(t("sites:mesh.dialog.errors.name"));
    if (!p) return setError(t("sites:mesh.dialog.errors.technology"));
    // A mesh keeps a range: clearing it is a 409, so it is asked for here.
    if (!r) return setError(t("sites:mesh.dialog.errors.range"));
    if (!parseSubnet(r)) return setError(t("sites:mesh.dialog.errors.badRange"));
    const body: OverlayUpdate = {};
    if (n !== overlay.name) body.name = n;
    if (p !== overlay.provider) body.provider = p;
    if (r !== (overlay.subnet ?? "")) body.subnet = r;
    if (topology !== overlay.topology) body.topology = topology;
    if (d !== (overlay.description ?? "")) body.description = d || null;
    if (Object.keys(body).length === 0) return onClose();
    save.mutate(body);
  };

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => !open && onClose()}
      size="md"
      aria-label={t("meshPane.editTitle")}
    >
      {(close) => (
        <>
          <ModalHeader
            icon={Waypoints}
            title={t("meshPane.editTitle")}
            context={overlay && <span className="font-mono">{overlay.name}</span>}
          />
          <ModalBody className="gap-4 py-4">
            <ModalSection icon={Waypoints} title={t("sites:mesh.dialog.sections.mesh")}>
              <div className="grid gap-3 sm:grid-cols-2">
                <TextInput
                  label={t("common:fields.name")}
                  value={name}
                  onValueChange={setName}
                  inputClassName="font-mono"
                  autoCapitalize="off"
                  spellCheck="false"
                />
                <div className="flex flex-col gap-1.5">
                  <TextInput
                    label={t("sites:mesh.dialog.technology")}
                    placeholder={t("sites:mesh.dialog.technologyPlaceholder")}
                    value={provider}
                    onValueChange={setProvider}
                  />
                  <div className="flex flex-wrap gap-1.5">
                    {TECHNOLOGIES.map((tech) => (
                      <button
                        key={tech}
                        type="button"
                        onClick={() => setProvider(tech)}
                        aria-pressed={isTechnology(provider, tech)}
                        className={chipClass({
                          tone: isTechnology(provider, tech) ? "secondary" : "neutral",
                          className: "cursor-pointer hover:border-foreground/20",
                        })}
                      >
                        {tech}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <MeshTopologySelect value={topology} onChange={setTopology} />
              <TextInput
                label={t("sites:mesh.dialog.range")}
                placeholder={t("sites:mesh.dialog.rangePlaceholder")}
                description={t("meshPane.rangeHint")}
                value={range}
                onValueChange={setRange}
                inputClassName="font-mono"
                autoCapitalize="off"
                spellCheck="false"
              />
              <TextAreaInput
                label={t("common:fields.description")}
                value={description}
                onValueChange={setDescription}
                minRows={2}
              />
            </ModalSection>
            <ModalError>{error}</ModalError>
          </ModalBody>
          <ModalFooter>
            <Button variant="outline" onPress={close}>
              {t("common:actions.cancel")}
            </Button>
            <Button variant="primary" onPress={onSave} isLoading={save.isPending}>
              {t("common:actions.save")}
            </Button>
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
