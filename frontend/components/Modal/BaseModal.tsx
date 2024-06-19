import { useDisclosure } from "@mantine/hooks";
import { Modal, Button } from "@mantine/core";
import { ReactNode } from "react";

interface BaseModalProps {
  children: ReactNode;
  title: string;
}

export function BaseModal({ children, title }: BaseModalProps) {
  const [opened, { open, close }] = useDisclosure(false);

  return (
    <>
      <Modal opened={opened} onClose={close} title={title}>
        {children}
      </Modal>

      <Button onClick={open}>Open modal</Button>
    </>
  );
}
