import { useState } from "react";
import { LogOut, Pencil } from "lucide-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Trans, useTranslation } from "react-i18next";

import type { Site, SiteMesh } from "@/api/schemas";
import { deleteMeshSite } from "@/api/endpoints/overlays";
import { Button } from "@/components/ui/Button";
import { Tooltip } from "@/components/ui/Tooltip";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { MeshJoinModal, invalidateMeshes } from "./MeshJoinModal";

/**
 * A manual mesh row's actions on the site page: Edit (the Join dialog,
 * prefilled with this site's part) and Leave, which asks first. Leaving
 * removes the site's routes and its routers' member rows; their interfaces
 * on the mesh network stay. The caller draws this only for a writable
 * scope and a mesh no integration manages.
 */
export function MeshRowActions({ site, mesh }: { site: Site; mesh: SiteMesh }) {
  const { t } = useTranslation("sites");
  const queryClient = useQueryClient();
  const [editOpen, setEditOpen] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);

  const leaveMutation = useMutation({
    mutationFn: () => deleteMeshSite(mesh.overlay_id, site.id),
    onSuccess: () => {
      invalidateMeshes(queryClient);
      setLeaveOpen(false);
    },
  });

  const ifaces = [...new Set(mesh.routers.flatMap((r) => (r.interface_label ? [r.interface_label] : [])))];
  const mono = <span className="font-mono" />;

  return (
    <div className="inline-flex items-center gap-0.5 shrink-0">
      <Tooltip content={t("mesh.edit")}>
        <Button
          isIconOnly
          size="sm"
          variant="ghost"
          className="!rounded-full !w-7 !h-7 !min-w-0"
          onPress={() => setEditOpen(true)}
          aria-label={t("mesh.edit")}
        >
          <Pencil size={13} className="text-default-400" />
        </Button>
      </Tooltip>
      <Tooltip content={t("mesh.leave")}>
        <Button
          isIconOnly
          size="sm"
          variant="ghost"
          className="!rounded-full !w-7 !h-7 !min-w-0 text-danger"
          onPress={() => setLeaveOpen(true)}
          aria-label={t("mesh.leave")}
        >
          <LogOut size={13} />
        </Button>
      </Tooltip>

      <MeshJoinModal site={site} mesh={mesh} isOpen={editOpen} onClose={() => setEditOpen(false)} />

      <ConfirmDialog
        isOpen={leaveOpen}
        onClose={() => setLeaveOpen(false)}
        onConfirm={() => leaveMutation.mutate()}
        isLoading={leaveMutation.isPending}
        title={<Trans t={t} i18nKey="mesh.leaveTitle" values={{ mesh: mesh.name }} components={{ mono }} />}
        description={
          ifaces.length > 0 ? (
            <Trans
              t={t}
              i18nKey="mesh.leaveDescription"
              values={{ site: site.name, iface: ifaces.join(", ") }}
              components={{ mono }}
            />
          ) : (
            t("mesh.leaveDescriptionNoIface", { site: site.name })
          )
        }
        confirmLabel={t("mesh.leaveConfirm")}
      />
    </div>
  );
}
