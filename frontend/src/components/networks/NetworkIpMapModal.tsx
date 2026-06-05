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
  Cluster,
  Host,
  Interface,
  Network,
  NetworkAppliance,
  Vip,
} from "@/api/schemas";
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
      backdrop="blur"
      size="5xl"
      placement="center"
      scrollBehavior="inside"
      classNames={{
        base: "sm:!rounded-3xl bg-content1/95 border border-foreground/[0.08] h-dvh sm:h-[85vh] !max-h-dvh sm:!max-h-[85vh] !m-0 sm:my-0 !rounded-none sm:!max-w-[min(96vw,1600px)]",
        wrapper: "items-stretch sm:items-center !p-0 sm:p-4 [&>*]:!max-h-dvh",
        backdrop: "bg-background/70 backdrop-blur-md",
        header: "border-b border-foreground/[0.06] shrink-0 pt-safe-modal sm:!pt-3",
        body: "flex flex-col min-h-0 overflow-hidden !p-0",
        footer: "border-t border-foreground/[0.06] shrink-0 pb-safe-modal sm:!pb-3",
        closeButton: "hover:bg-foreground/[0.06] top-safe-modal sm:!top-2",
      }}
    >
      <ModalContent>
        {(close) => (
          <>
            <ModalHeader className="flex flex-col gap-2 pb-4">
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
                    variant="flat"
                    classNames={{
                      base: "h-6 bg-primary/15 border border-primary/30",
                      content:
                        "text-[10px] font-mono uppercase tracking-wider px-1.5 text-primary-300",
                    }}
                  >
                    VLAN {network.vlan}
                  </Chip>
                )}
              </div>
            </ModalHeader>

            <ModalBody>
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

            <ModalFooter className="pt-4">
              <Button
                variant="light"
                className="!rounded-2xl"
                onPress={close}
              >
                Close
              </Button>
            </ModalFooter>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}
