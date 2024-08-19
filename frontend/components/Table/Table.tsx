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

// TODO: refactor
// TODO: edit, remove and view functionality
// TODO: Action header cleaning
// TODO: Add new VLAN
// TODO: Limit rows

interface RowData {
  id: number;
  name: string;
  vlan_id: number;
  site: string;
  network: string;
  description: string;
}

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

function filterData(data: RowData[], search: string) {
  const query = search.toLowerCase().trim();
  return data.filter((item) =>
    keys(data[0]).some((key) => {
      const value = item[key];
      if (typeof value === "string") {
        return value.toLowerCase().includes(query);
      }
      return false;
    })
  );
}

function sortData(
  data: RowData[],
  payload: { sortBy: keyof RowData | null; reversed: boolean; search: string }
) {
  const { sortBy } = payload;

  if (!sortBy) {
    return filterData(data, payload.search);
  }

  return filterData(
    [...data].sort((a, b) => {
      if (payload.reversed) {
        return b[sortBy].toString().localeCompare(a[sortBy].toString());
      }

      return a[sortBy].toString().localeCompare(b[sortBy].toString());
    }),
    payload.search
  );
}

const data = [
  {
    id: 1,
    name: "VLAN_Admin",
    vlan_id: 10,
    site: "Azzate",
    network: "10.10.0.0/24",
    description: "Vlan degli admin",
  },
  {
    id: 2,
    name: "VLAN_2",
    vlan_id: 20,
    site: "Site 2",
    network: "192.168.0.0/24",
    description: "VLAN 2 description",
  },
  {
    id: 3,
    name: "VLAN_3",
    vlan_id: 30,
    site: "Site 3",
    network: "172.16.0.0/24",
    description: "VLAN 3 description",
  },
  {
    id: 4,
    name: "VLAN_4",
    vlan_id: 40,
    site: "Site 4",
    network: "10.0.0.0/24",
    description: "VLAN 4 description",
  },
  {
    id: 5,
    name: "VLAN_5",
    vlan_id: 50,
    site: "Site 5",
    network: "192.168.1.0/24",
    description: "VLAN 5 description",
  },
  {
    id: 6,
    name: "VLAN_6",
    vlan_id: 60,
    site: "Site 6",
    network: "172.16.1.0/24",
    description: "VLAN 6 description",
  },
  {
    id: 7,
    name: "VLAN_7",
    vlan_id: 70,
    site: "Site 7",
    network: "10.0.1.0/24",
    description: "VLAN 7 description",
  },
  {
    id: 8,
    name: "VLAN_8",
    vlan_id: 80,
    site: "Site 8",
    network: "192.168.2.0/24",
    description: "VLAN 8 description",
  },
  {
    id: 9,
    name: "VLAN_9",
    vlan_id: 90,
    site: "Site 9",
    network: "172.16.2.0/24",
    description: "VLAN 9 description",
  },
  {
    id: 10,
    name: "VLAN_10",
    vlan_id: 100,
    site: "Site 10",
    network: "10.0.2.0/24",
    description: "VLAN 10 description",
  },
  {
    id: 11,
    name: "VLAN_11",
    vlan_id: 110,
    site: "Site 11",
    network: "192.168.3.0/24",
    description: "VLAN 11 description",
  },
  {
    id: 12,
    name: "VLAN_12",
    vlan_id: 120,
    site: "Site 12",
    network: "172.16.3.0/24",
    description: "VLAN 12 description",
  },
  {
    id: 13,
    name: "VLAN_13",
    vlan_id: 130,
    site: "Site 13",
    network: "10.0.3.0/24",
    description: "VLAN 13 description",
  },
  {
    id: 14,
    name: "VLAN_14",
    vlan_id: 140,
    site: "Site 14",
    network: "192.168.4.0/24",
    description: "VLAN 14 description",
  },
  {
    id: 15,
    name: "VLAN_15",
    vlan_id: 150,
    site: "Site 15",
    network: "172.16.4.0/24",
    description: "VLAN 15 description",
  },
  {
    id: 16,
    name: "VLAN_16",
    vlan_id: 160,
    site: "Site 16",
    network: "10.0.4.0/24",
    description: "VLAN 16 description",
  },
  {
    id: 17,
    name: "VLAN_17",
    vlan_id: 170,
    site: "Site 17",
    network: "192.168.5.0/24",
    description: "VLAN 17 description",
  },
  {
    id: 18,
    name: "VLAN_18",
    vlan_id: 180,
    site: "Site 18",
    network: "172.16.5.0/24",
    description: "VLAN 18 description",
  },
  {
    id: 19,
    name: "VLAN_19",
    vlan_id: 190,
    site: "Site 19",
    network: "10.0.5.0/24",
    description: "VLAN 19 description",
  },
  {
    id: 20,
    name: "VLAN_20",
    vlan_id: 200,
    site: "Site 20",
    network: "192.168.6.0/24",
    description: "VLAN 20 description",
  },
];

export function VlanTable() {
  const [search, setSearch] = useState("");
  const [sortedData, setSortedData] = useState(data);
  const [sortBy, setSortBy] = useState<keyof RowData | null>(null);
  const [reverseSortDirection, setReverseSortDirection] = useState(false);

  const setSorting = (field: keyof RowData) => {
    const reversed = field === sortBy ? !reverseSortDirection : false;
    setReverseSortDirection(reversed);
    setSortBy(field);
    setSortedData(sortData(data, { sortBy: field, reversed, search }));
  };

  const handleSearchChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const { value } = event.currentTarget;
    setSearch(value);
    setSortedData(
      sortData(data, { sortBy, reversed: reverseSortDirection, search: value })
    );
  };

  const rows = sortedData.map((row) => (
    <MantineTable.Tr key={row.name}>
      <MantineTable.Td>{row.name}</MantineTable.Td>
      <MantineTable.Td>{row.vlan_id}</MantineTable.Td>
      <MantineTable.Td>{row.site}</MantineTable.Td>
      <MantineTable.Td>{row.network}</MantineTable.Td>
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
        onChange={handleSearchChange}
      />
      <MantineTable
        horizontalSpacing="md"
        verticalSpacing="xs"
        miw={700}
        layout="fixed">
        <MantineTable.Tbody>
          <MantineTable.Tr>
            <Th
              sorted={sortBy === "name"}
              reversed={reverseSortDirection}
              onSort={() => setSorting("name")}>
              Name
            </Th>
            <Th
              sorted={sortBy === "vlan_id"}
              reversed={reverseSortDirection}
              onSort={() => setSorting("vlan_id")}>
              VLAN ID
            </Th>
            <Th
              sorted={sortBy === "site"}
              reversed={reverseSortDirection}
              onSort={() => setSorting("site")}>
              Site
            </Th>
            <Th
              sorted={sortBy === "network"}
              reversed={reverseSortDirection}
              onSort={() => setSorting("network")}>
              Network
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
