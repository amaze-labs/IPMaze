import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  Chip,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@heroui/react";
import {
  Boxes,
  MapPin,
  Network as NetworkIcon,
  Pencil,
  Trash2,
  Waypoints,
} from "lucide-react";
import { format, formatDistanceToNow } from "date-fns";

import { Cluster, Network, Site, Vip } from "@/api/schemas";
import { deleteVip } from "@/api/endpoints/vips";
import { clusterColor } from "@/lib/clusterColor";
import { UuidChip } from "@/components/common/UuidChip";
import { DetailsSection } from "@/components/common/DetailsSection";
import { DetailsField } from "@/components/common/DetailsField";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { VipFormModal } from "@/components/vips/VipFormModal";

interface VipDetailsModalProps {
  isOpen: boolean;
  onClose: () => void;
  vip: Vip | null;
  networks: Network[];
  sites: Site[];
  clusters: Cluster[];
}

/**
 * Read-only details for a VIP. Mirrors the look of the resource detail
 * pages but stays in modal form because VIPs carry too little data to
 * justify a dedicated route.
 *
 * "Edit" stacks the existing `VipFormModal` on top.
 */
export function VipDetailsModal({
  isOpen,
  onClose,
  vip,
  networks,
  sites,
  clusters,
}: VipDetailsModalProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [editOpen, setEditOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const network = useMemo(
    () => (vip ? networks.find((n) => n.id === vip.network_id) : undefined),
    [vip, networks]
  );
  const site = useMemo(
    () =>
      network ? sites.find((s) => s.id === network.site_id) : undefined,
    [network, sites]
  );
  const cluster = useMemo(
    () =>
      vip && vip.cluster_id
        ? clusters.find((c) => c.id === vip.cluster_id)
        : undefined,
    [vip, clusters]
  );

  const deleteMutation = useMutation({
    mutationFn: async () => deleteVip(vip!.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["vips"] });
      setConfirmDeleteOpen(false);
      onClose();
    },
  });

  if (!vip) return null;

  const colors = cluster ? clusterColor(cluster.id) : null;

  return (
    <>
      <Modal
        isOpen={isOpen}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        backdrop="blur"
        size="2xl"
        placement="center"
        scrollBehavior="inside"
        classNames={{
          base: "sm:!rounded-3xl !rounded-none !m-0 sm:my-0 h-dvh sm:h-auto !max-h-dvh sm:!max-h-[calc(100dvh-2rem)] bg-content1/95 border border-foreground/[0.08]",
          wrapper: "items-stretch sm:items-center !p-0 sm:p-4",
          backdrop: "bg-background/70 backdrop-blur-md",
          header: "border-b border-foreground/[0.06]",
          footer: "border-t border-foreground/[0.06]",
          closeButton: "hover:bg-foreground/[0.06]",
        }}
      >
        <ModalContent>
          {(close) => (
            <>
              <ModalHeader className="flex flex-col gap-2 pb-4">
                <span className="text-[10px] uppercase tracking-[0.22em] text-primary-300 font-medium">
                  Virtual IP
                </span>
                <span className="text-xl font-semibold tracking-tight font-mono leading-tight flex items-center gap-2">
                  <Waypoints size={20} style={{ color: "#EC4899" }} />
                  {vip.hostname}
                </span>
                <div className="pt-0.5">
                  <UuidChip value={vip.id} truncate={false} />
                </div>
                {vip.description ? (
                  <p className="text-sm text-default-400 mt-1 leading-relaxed">
                    {vip.description}
                  </p>
                ) : null}
              </ModalHeader>

              <ModalBody className="py-5 space-y-5">
                <DetailsSection title="Addressing">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                    <DetailsField label="IP" value={vip.ip} mono />
                    <DetailsField label="MAC" value={vip.mac} mono />
                  </div>
                </DetailsSection>

                <DetailsSection title="Topology">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
                    <DetailsField
                      label="Network"
                      icon={<NetworkIcon size={11} />}
                      value={
                        network ? (
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              navigate(`/networks/${network.id}`);
                            }}
                            className="font-mono hover:text-primary-300 transition-colors underline-offset-2 hover:underline"
                          >
                            {network.subnet}
                          </button>
                        ) : null
                      }
                    />
                    <DetailsField
                      label="Site"
                      icon={<MapPin size={11} />}
                      value={
                        site ? (
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              navigate(`/sites/${site.id}`);
                            }}
                            className="hover:text-primary-300 transition-colors underline-offset-2 hover:underline"
                          >
                            {site.name}
                          </button>
                        ) : null
                      }
                    />
                    <DetailsField
                      label="Cluster"
                      icon={<Boxes size={11} />}
                      value={
                        cluster && colors ? (
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              navigate(`/clusters/${cluster.id}`);
                            }}
                            className="inline-flex items-center h-6 px-2 rounded-full border text-[10px] uppercase tracking-wider font-medium whitespace-nowrap hover:opacity-80 transition-opacity"
                            style={{
                              borderColor: colors.borderColor,
                              color: colors.color,
                            }}
                          >
                            {cluster.name}
                          </button>
                        ) : null
                      }
                    />
                  </div>
                </DetailsSection>

                <DetailsSection title="Metadata">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                    <DetailsField
                      label="Created"
                      value={
                        <span title={format(new Date(vip.created_at), "PPpp")}>
                          {formatDistanceToNow(new Date(vip.created_at), {
                            addSuffix: true,
                          })}
                        </span>
                      }
                    />
                    <DetailsField
                      label="Updated"
                      value={
                        <span title={format(new Date(vip.updated_at), "PPpp")}>
                          {formatDistanceToNow(new Date(vip.updated_at), {
                            addSuffix: true,
                          })}
                        </span>
                      }
                    />
                  </div>
                </DetailsSection>
              </ModalBody>

              <ModalFooter className="pt-4 flex items-center justify-between">
                <Button
                  type="button"
                  variant="light"
                  color="danger"
                  className="!rounded-2xl"
                  startContent={<Trash2 size={14} />}
                  isLoading={deleteMutation.isPending}
                  onPress={() => setConfirmDeleteOpen(true)}
                >
                  Delete
                </Button>
                <div className="flex items-center gap-2">
                  <Button
                    variant="light"
                    className="!rounded-2xl"
                    onPress={close}
                  >
                    Close
                  </Button>
                  <Button
                    color="primary"
                    className="!rounded-2xl shadow-glow-sm font-medium"
                    startContent={<Pencil size={14} />}
                    onPress={() => setEditOpen(true)}
                  >
                    Edit
                  </Button>
                </div>
              </ModalFooter>
            </>
          )}
        </ModalContent>
      </Modal>

      {/* Stacked edit modal — keeps the details visible behind. */}
      <VipFormModal
        isOpen={editOpen}
        onClose={() => setEditOpen(false)}
        vip={vip}
        networks={networks}
        clusters={clusters}
      />

      <ConfirmDialog
        isOpen={confirmDeleteOpen}
        onClose={() => setConfirmDeleteOpen(false)}
        onConfirm={() => deleteMutation.mutate()}
        title={`Delete "${vip.hostname}"?`}
        description={
          <>
            This will permanently remove the VIP. This action cannot be undone.
          </>
        }
        confirmLabel="Delete VIP"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMutation.isPending}
      />
    </>
  );
}
