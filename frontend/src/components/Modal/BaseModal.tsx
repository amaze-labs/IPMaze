import { useDisclosure } from "@mantine/hooks";
import { Modal, Button } from "@mantine/core";
import { ReactNode } from "react";

interface BaseModalProps {
  children: ReactNode;
  title: string;
  submitLabel?: string;
  buttonLabel: string;
}

export function BaseModal({
  children,
  title,
  submitLabel,
  buttonLabel,
}: BaseModalProps) {
  const [opened, { open, close }] = useDisclosure(false);

  return (
    <>
      <Modal opened={opened} onClose={close} title={title}>
        {children}

        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            marginTop: "20px",
          }}>
          <Button onClick={close} variant="default">
            Close
          </Button>
          <Button onClick={close} variant="light">
            {submitLabel || "Submit"}
          </Button>
        </div>
      </Modal>
      <div>
        <Button onClick={open}>{buttonLabel}</Button>
      </div>
    </>
  );
}
