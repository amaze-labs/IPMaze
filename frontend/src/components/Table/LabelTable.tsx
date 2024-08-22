import { UnstyledButton, Group, Table } from "@mantine/core";
import { IconEdit, IconTrash, IconEye } from "@tabler/icons-react";

const data: Label[] = [
  {
    id: 1,
    name: "Prod-Server",
    description: "Prodoction Server",
  },
];

export default function LabelTable() {
  const rows = data.map((element) => (
    <Table.Tr key={element.id}>
      <Table.Td>{element.name}</Table.Td>
      <Table.Td>{element.description}</Table.Td>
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
    </Table.Tr>
  ));

  return (
    <Table>
      <Table.Thead>
        <Table.Tr>
          <Table.Th>Name</Table.Th>
          <Table.Th>Description</Table.Th>
          <Table.Th>Actions</Table.Th>
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>{rows}</Table.Tbody>
    </Table>
  );
}
