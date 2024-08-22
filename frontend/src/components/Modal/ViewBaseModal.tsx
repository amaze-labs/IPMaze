import { useDisclosure } from "@mantine/hooks";
import { Modal, Button, UnstyledButton } from "@mantine/core";
import { ReactNode } from "react";
import { IconEye } from "@tabler/icons-react";

interface BaseModalProps {
  children: ReactNode;
  title: string;
}

export function ViewBaseModal({ children, title }: BaseModalProps) {
  const [opened, { open, close }] = useDisclosure(false);

  return (
    <>
      <Modal opened={opened} onClose={close} title={title} size={"100rem"}>
        {children}
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            marginTop: "20px",
          }}></div>
      </Modal>
      <div>
        <UnstyledButton onClick={open}>
          <IconEye />
        </UnstyledButton>
      </div>
    </>
  );
}
