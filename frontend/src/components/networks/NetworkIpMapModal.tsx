import { Chip } from "@heroui/react";

import {
  Cluster,
  Host,
  Interface,
  Network,
  NetworkAppliance,
  Vip,
} from "@/api/schemas";
import { Button } from "@/components/ui/Button";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { NetworkIpMap } from "./NetworkIpMap";

/**
 * Thin modal wrapper around `NetworkIpMap` — kept for the
 * NetworksPage launcher (clicking "IP map" on a network card).
 *
 * The actual rendering logic lives in `NetworkIpMap.tsx`, which is
 * also used directly (without a modal) inside `NetworkDetailsPage`.
 */

interface NetworkIpMapModalProps {
  isOpen: boolean;
  onClose: () => void;
  network: Network;
  interfaces: Interface[];
  hosts: Host[];
  vips: Vip[];
  clusters: Cluster[];
  appliances?: NetworkAppliance[];
}

export function NetworkIpMapModal({
  isOpen,
  onClose,
  network,
  interfaces,
  hosts,
  vips,
  clusters,
  appliances = [],
}: NetworkIpMapModalProps) {
  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="5xl"
      // Wider and taller than the standard modal: the IP map fills a fixed
      // 85vh pane at up to 1600px, and its body scrolls on its own.
      className="sm:!h-[85vh] sm:!max-w-[min(96vw,1600px)] sm:!rounded-3xl"
    >
      {(close) => (
        <>
          <ModalHeader className="flex flex-col gap-2 pb-4 shrink-0">
            <span className="text-[10px] uppercase tracking-[0.22em] text-primary-300 font-medium">
              IP map
            </span>
            <div className="flex items-baseline gap-3 flex-wrap">
              <span className="text-xl font-semibold tracking-tight font-mono leading-tight">
                {network.subnet}
              </span>
              {network.vlan != null && (
                <Chip
                  size="sm"
                  variant="soft"
                  className="h-6 rounded-full bg-primary/15 border border-primary/30"
                >
                  <Chip.Label className="text-[10px] font-mono uppercase tracking-wider px-1.5 text-primary-300">
                    VLAN {network.vlan}
                  </Chip.Label>
                </Chip>
              )}
            </div>
          </ModalHeader>

          <ModalBody className="flex flex-col min-h-0 overflow-hidden !p-0">
            <NetworkIpMap
              network={network}
              interfaces={interfaces}
              hosts={hosts}
              vips={vips}
              clusters={clusters}
              appliances={appliances}
              fillParent
            />
          </ModalBody>

          <ModalFooter className="pt-4 shrink-0">
            <Button
              variant="ghost"
              className="!rounded-2xl"
              onPress={close}
            >
              Close
            </Button>
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
