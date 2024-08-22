import { UnstyledButton, Group, Table } from "@mantine/core";
import { IconEdit, IconTrash, IconEye } from "@tabler/icons-react";
import { vlan } from "../../types/vlan";
import { useGuiContext } from "../../context/GuiContext";

const data: vlan[] = [
  {
    id: 1,
    name: "VLAN_Admin",
    vlan_tag: 10,
    site_id: 1,
    network_id: 1,
    description: "Vlan degli admin",
  },
];

export default function VlanTable() {
  const { mode } = useGuiContext();
  const rows = data.map((element) => (
    <Table.Tr key={element.id}>
      <Table.Td>{element.name}</Table.Td>
      <Table.Td>{element.vlan_tag}</Table.Td>
      <Table.Td>{element.site_id}</Table.Td>
      <Table.Td>{element.network_id}</Table.Td>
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
          <Table.Th>Name</Table.Th>
          <Table.Th>VLAN TAG</Table.Th>
          <Table.Th>SITE ID</Table.Th>
          <Table.Th>NETWORK ID</Table.Th>
          {mode == "edit" && <Table.Th>Actions</Table.Th>}
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>{rows}</Table.Tbody>
    </Table>
  );
}
