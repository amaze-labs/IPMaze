import { ReactNode } from "react";
import {
  UnstyledButton,
  Group,
  Text,
  TextInput,
  Table,
  Modal,
  Button,
  Card,
  ButtonGroup,
  Select,
} from "@mantine/core";
import {
  IconEdit,
  IconTrash,
  IconEye,
  IconNetwork,
  IconPlus,
} from "@tabler/icons-react";

import { useDisclosure } from "@mantine/hooks";
import Host from "../../types/host";
import { useGuiContext } from "../../context/GuiContext";

const data: Host[] = [
  {
    id: 1,
    hostname: "host1",
    label: [1, 2, 3],
    interface: [
      {
        id: 1,
        ip: "192.168.1.1",
        mac: "00:00:00:00:00:00",
        network_id: 1,
        host_id: 1,
        name: "eth0",
        tagged: false,
      },
    ],
    description: "Host 1",
  },
];

export function HostTable() {
  const { mode } = useGuiContext();
  const rows = data.map((element) => (
    <Table.Tr key={element.id}>
      <Table.Td>{element.hostname}</Table.Td>
      <Table.Td>{element.label}</Table.Td>
      <Table.Td>{element.interface ? element.interface.length : 0}</Table.Td>
      <Table.Td>{element.description}</Table.Td>

      {mode === "edit" && (
        <Table.Td>
          <Group>
            <ViewHostModal title={element.hostname + " Info"}>
              {displayHostInfo(element)}
            </ViewHostModal>
            <UnstyledButton>
              <IconEdit />
            </UnstyledButton>
            <UnstyledButton>
              <IconTrash />
            </UnstyledButton>
          </Group>
        </Table.Td>
      )}
    </Table.Tr>
  ));

  return (
    <Table>
      <Table.Thead>
        <Table.Tr>
          <Table.Th>Hostname</Table.Th>
          <Table.Th>Label</Table.Th>
          <Table.Th>Interfaces</Table.Th>
          <Table.Th>Description</Table.Th>
          {mode == "edit" && <Table.Th>Actions</Table.Th>}
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>{rows}</Table.Tbody>
    </Table>
  );

  interface BaseModalProps {
    children: ReactNode;
    title: string;
    onClick?(): void;
  }

  function ViewHostModal({ children, title }: BaseModalProps) {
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

  function AddNewInterface({ children, title }: BaseModalProps) {
    const [opened, { open, close }] = useDisclosure(false);
    return (
      <>
        <Modal opened={opened} onClose={close} title={title} size={"md"}>
          {children}
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              marginTop: "20px",
            }}></div>
          <ButtonGroup style={{ marginTop: "10px" }}>
            <Button onClick={close}>Add</Button>
          </ButtonGroup>
        </Modal>
        <div>
          <UnstyledButton onClick={open}>
            <IconPlus />
          </UnstyledButton>
        </div>
      </>
    );
  }

  function displayHostInfo(host: Host): JSX.Element {
    return (
      <>
        <Text>Hostname: {host.hostname}</Text>
        <Text>Label: {host.label}</Text>
        <Text>Description: {host.description}</Text>
        <Text>Interfaces:</Text>
        <div style={{ marginTop: "15px", display: "flex", flex: "1 1 auto" }}>
          {host.interface?.map((element) => (
            <Card key={element.id} shadow="sm" padding="lg" radius="md" w={250}>
              <div style={{ padding: "10px" }}>
                <Card.Section
                  style={{
                    display: "flex",
                    justifyContent: "center",
                    marginBottom: "10px",
                  }}>
                  <IconNetwork size={"40px"} />
                </Card.Section>
                <Card.Section>
                  <Text>IP: {element.ip}</Text>
                  <Text>MAC: {element.mac}</Text>
                  <Text>Network ID: {element.network_id}</Text>
                  <Text>Host ID: {element.host_id}</Text>
                  <Text>Name: {element.name}</Text>
                  <Text>Tagged: {element.tagged.toString()}</Text>
                </Card.Section>
              </div>
            </Card>
          ))}
          {
            // TODO: add onHove animation
          }
          <Card
            shadow="sm"
            padding="lg"
            radius="md"
            w={250}
            component="div"
            style={{
              marginLeft: "10px",
              display: "flex",
              justifyContent: "center",
              alignItems: "center",
            }}>
            <AddNewInterface title="New Interface">
              <TextInput
                label="Interface Name"
                placeholder="Add new interface"
              />
              <TextInput label="IP Address" placeholder="IP" />
              <TextInput label="MAC Address" placeholder="MAC" />
              <Select
                label="Network"
                placeholder="Select a network"
                data={["192.168.1.1/24"]}
              />
              <Select
                label="Is Tagged"
                placeholder="Select a value"
                data={["true", "false"]}
                defaultValue="false"
              />
            </AddNewInterface>
          </Card>
        </div>
      </>
    );
  }
}
