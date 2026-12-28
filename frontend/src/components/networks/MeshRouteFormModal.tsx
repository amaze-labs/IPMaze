import { Waypoints } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import type { Overlay, OverlayRoute } from "@/api/schemas";
import { updateOverlayRoute, type OverlayRouteUpdate } from "@/api/endpoints/overlays";
import { invalidateMeshes } from "@/components/sites/MeshJoinModal";
import { Button } from "@/components/ui/Button";
import { TextInput, ToggleSwitch } from "@/components/ui/fields";
import { Modal, ModalBody, ModalError, ModalFooter, ModalHeader, ModalSection } from "@/components/ui/Modal";

/** The API's range for a route metric (`RouteMetric`). */
const METRIC_MIN = 1;
const METRIC_MAX = 9999;

export interface MeshRouteFormModalProps {
  overlay: Overlay;
  route: OverlayRoute | null;
  /** How the route is named in the header: `router · subnet`. */
  routerName: string;
  isOpen: boolean;
  onClose(): void;
}

/**
 * Edit one route of a hand-made mesh (#401): its metric (lower wins among
 * the routers of one entry), masquerade and whether it is in use. What it
 * advertises, where and through whom is the site's mesh dialog.
 */
export function MeshRouteFormModal({ overlay, route, routerName, isOpen, onClose }: MeshRouteFormModalProps) {
  const { t } = useTranslation(["networks", "common"]);
  const queryClient = useQueryClient();
  const [metric, setMetric] = useState("");
  const [masquerade, setMasquerade] = useState(true);
  const [enabled, setEnabled] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const wasOpen = useRef(false);
  useEffect(() => {
    const opening = isOpen && !wasOpen.current;
    wasOpen.current = isOpen;
    if (!opening || !route) return;
    setMetric(String(route.metric));
    setMasquerade(route.masquerade);
    setEnabled(route.enabled);
    setError(null);
  }, [isOpen, route]);

  const save = useMutation({
    mutationFn: (body: OverlayRouteUpdate) => updateOverlayRoute(overlay.id, route!.id, body),
    onSuccess: () => {
      invalidateMeshes(queryClient);
      onClose();
    },
  });

  const onSave = () => {
    if (!route) return;
    setError(null);
    const m = Number(metric.trim());
    if (!Number.isInteger(m) || m < METRIC_MIN || m > METRIC_MAX) {
      return setError(t("meshPane.routes.errors.metric", { min: METRIC_MIN, max: METRIC_MAX }));
    }
    const body: OverlayRouteUpdate = {};
    if (m !== route.metric) body.metric = m;
    if (masquerade !== route.masquerade) body.masquerade = masquerade;
    if (enabled !== route.enabled) body.enabled = enabled;
    if (Object.keys(body).length === 0) return onClose();
    save.mutate(body);
  };

  const title = t("meshPane.routes.editTitle");
  return (
    <Modal isOpen={isOpen} onOpenChange={(open) => !open && onClose()} size="sm" fit aria-label={title}>
      {(close) => (
        <>
          <ModalHeader
            icon={Waypoints}
            title={title}
            context={
              route && (
                <span className="font-mono">
                  {routerName} · {route.subnet}
                </span>
              )
            }
          />
          <ModalBody className="gap-4 py-4">
            <ModalSection icon={Waypoints} title={t("meshPane.routes.section")}>
              <TextInput
                label={t("meshPane.routes.metric")}
                description={t("meshPane.routes.metricHint")}
                value={metric}
                onValueChange={setMetric}
                inputMode="numeric"
                inputClassName="font-mono tabular-nums"
              />
              <ToggleSwitch isSelected={masquerade} onValueChange={setMasquerade}>
                {t("meshPane.routes.masquerade")}
              </ToggleSwitch>
              <ToggleSwitch isSelected={enabled} onValueChange={setEnabled}>
                {t("meshPane.routes.enabled")}
              </ToggleSwitch>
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
