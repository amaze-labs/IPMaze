import { UnstyledButton, Group, Table } from "@mantine/core";
import { IconEdit, IconTrash, IconEye } from "@tabler/icons-react";
import { Network } from "../../types/network";
import { useGuiContext } from "../../context/GuiContext";

const data: Network[] = [
  {
    id: 1,
    site_id: 1,
    wifi_id: 1,
    description: "Subnet Lab",
    dhcp_range: "10.10.143.100-254",
    gateway: "10.10.143.1",
    subnet: "10.10.143.1/24",
    vlan_id: 1,
  },
];

export default function NetworkTable() {
  const { mode } = useGuiContext();
  const rows = data.map((element) => (
    <Table.Tr key={element.id}>
      <Table.Td>{element.subnet}</Table.Td>
      <Table.Td>{element.site_id}</Table.Td>
      <Table.Td>{element.wifi_id}</Table.Td>
      <Table.Td>{element.description}</Table.Td>
      {mode == "edit" && (
        <Table.Td>
          <Group>
            <UnstyledButton>
              <IconEye />
            </UnstyledButton>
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
          <Table.Th>Subnet</Table.Th>
          <Table.Th>SITE ID</Table.Th>
          <Table.Th>WIFI ID</Table.Th>
          <Table.Th>Description</Table.Th>
          {mode == "edit" && <Table.Th>Actions</Table.Th>}
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>{rows}</Table.Tbody>
    </Table>
  );
}
