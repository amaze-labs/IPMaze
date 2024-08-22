import { UnstyledButton, Group, Table } from "@mantine/core";
import { IconEdit, IconTrash, IconEye } from "@tabler/icons-react";

import { useContext } from "react";
import { Wifi } from "../../types/wifi";

const data: Wifi[] = [
  {
    id: 1,
    band: [1, 2, 3],
    description: "Guest Wifi",
    SSID: "Ferrario-Guest",
    network_id: 1,
    site_id: 1,
  },
];

export default function WifiTable() {
  const rows = data.map((element) => (
    <Table.Tr key={element.id}>
      <Table.Td>{element.SSID}</Table.Td>
      <Table.Td>
        {element.band.map((item, index) => {
          return (
            item + (element.band.length - 1 !== index ? " Ghz | " : " Ghz")
          );
        })}
      </Table.Td>
      <Table.Td>{element.site_id}</Table.Td>
      <Table.Td>{element.network_id}</Table.Td>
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
          <Table.Th>SSID</Table.Th>
          <Table.Th>Frequency</Table.Th>
          <Table.Th>SITE ID</Table.Th>
          <Table.Th>NETWORK ID</Table.Th>
          <Table.Th>Actions</Table.Th>
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>{rows}</Table.Tbody>
    </Table>
  );
}
