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
  band: number[];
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
    name: "Wifi-Guest",
    band: [2.4, 5.0],
    site: "Site 1",
    network: "192.168.0.0/24",
    description: "Guest WiFi network",
  },
  {
    id: 2,
    name: "Wifi-Internal",
    band: [2.4, 5.0, 6.0],
    site: "Site 2",
    network: "192.168.1.0/24",
    description: "Internal WiFi network",
  },
  {
    id: 4,
    name: "Wifi-Office",
    band: [5.0],
    site: "Site 4",
    network: "192.168.3.0/24",
    description: "Office WiFi network",
  },
  {
    id: 5,
    name: "Wifi-Admin",
    band: [5.0],
    site: "Site 4",
    network: "192.168.3.0/24",
    description: "Admin WiFi network",
  },
];

export function WifiTable() {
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
      <MantineTable.Td>
        {row.band.map((item, index) => {
          return item + (row.band.length - 1 !== index ? " Ghz | " : " Ghz");
        })}
      </MantineTable.Td>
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
              sorted={sortBy === "band"}
              reversed={reverseSortDirection}
              onSort={() => setSorting("band")}>
              Band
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
