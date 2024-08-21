import { useState } from "react";
import {
  Table as MantineTable,
  ScrollArea,
  UnstyledButton,
  Group,
  Text,
  Center,
  TextInput,
  rem,
  keys,
} from "@mantine/core";
import {
  IconSelector,
  IconChevronDown,
  IconChevronUp,
  IconSearch,
  IconEdit,
  IconTrash,
  IconEye,
} from "@tabler/icons-react";
import classes from "./Table.module.css";
import { Network } from "../../types/network";

// TODO: refactor
// TODO: edit, remove and view functionality
// TODO: Action header cleaning
// TODO: Add new VLAN
// TODO: Limit rows

interface ThProps {
  children: React.ReactNode;
  reversed: boolean;
  sorted: boolean;
  onSort(): void;
}

function Th({ children, reversed, sorted, onSort }: ThProps) {
  const Icon = sorted
    ? reversed
      ? IconChevronUp
      : IconChevronDown
    : IconSelector;
  return (
    <MantineTable.Th className={classes.th}>
      <UnstyledButton onClick={onSort} className={classes.control}>
        <Group justify="space-between">
          <Text fw={500} fz="sm">
            {children}
          </Text>
          <Center className={classes.icon}>
            <Icon style={{ width: rem(16), height: rem(16) }} stroke={1.5} />
          </Center>
        </Group>
      </UnstyledButton>
    </MantineTable.Th>
  );
}

const data = [
  {
    id: 1,
    subnet: "192.168.1.1",
    vlan_id: 1,
    wifi_id: 1,
    site_id: 1,
    description: "description",
    dhcp_range: "192.168.1.100-254",
    gateway: "192.168.1.1",
  },
];

export function NetworkTable() {
  const [search, setSearch] = useState("");
  const [sortedData, setSortedData] = useState(data);
  const [sortBy, setSortBy] = useState<keyof Network | null>(null);
  const [reverseSortDirection, setReverseSortDirection] = useState(false);

  const rows = sortedData.map((row) => (
    <MantineTable.Tr key={row.id}>
      <MantineTable.Td>{row.site_id}</MantineTable.Td>
      <MantineTable.Td>{row.subnet}</MantineTable.Td>
      <MantineTable.Td>{row.vlan_id}</MantineTable.Td>
      <MantineTable.Td>{0}</MantineTable.Td>
      <MantineTable.Td>{row.wifi_id}</MantineTable.Td>
      <MantineTable.Td>
        <Group>
          <UnstyledButton>
            <IconEye />
          </UnstyledButton>
          <UnstyledButton>
            <IconEdit />
          </UnstyledButton>
          {/* <UnstyledButton>
                    <IconTrash color="var(--mantine-color-red-8)" />
                </UnstyledButton> */}
        </Group>
      </MantineTable.Td>
    </MantineTable.Tr>
  ));

  return (
    <ScrollArea>
      <TextInput
        placeholder="Search by any field"
        mb="md"
        leftSection={
          <IconSearch
            style={{ width: rem(16), height: rem(16) }}
            stroke={1.5}
          />
        }
        value={search}
      />
      <MantineTable
        horizontalSpacing="md"
        verticalSpacing="xs"
        miw={700}
        layout="fixed">
        <MantineTable.Tbody>
          <MantineTable.Tr>
            <Th
              sorted={sortBy === "site_id"}
              reversed={reverseSortDirection}
              onSort={() => null}>
              Site ID
            </Th>
            <Th
              sorted={sortBy === "subnet"}
              reversed={reverseSortDirection}
              onSort={() => null}>
              Subnet
            </Th>
            <Th
              sorted={sortBy === "vlan_id"}
              reversed={reverseSortDirection}
              onSort={() => null}>
              VLAN ID
            </Th>
            <Th
              sorted={sortBy === "id"}
              reversed={reverseSortDirection}
              onSort={() => null}>
              Number of Hosts
            </Th>
            <Th
              sorted={sortBy === "wifi_id"}
              reversed={reverseSortDirection}
              onSort={() => null}>
              Wifi SSID
            </Th>
            <Th reversed={false} sorted={false} onSort={() => {}}>
              Actions
            </Th>
          </MantineTable.Tr>
        </MantineTable.Tbody>
        <MantineTable.Tbody>
          {rows.length > 0 ? (
            rows
          ) : (
            <MantineTable.Tr>
              <MantineTable.Td colSpan={Object.keys(data[0]).length}>
                <Text fw={500} ta="center">
                  Nothing found
                </Text>
              </MantineTable.Td>
            </MantineTable.Tr>
          )}
        </MantineTable.Tbody>
      </MantineTable>
    </ScrollArea>
  );
}
