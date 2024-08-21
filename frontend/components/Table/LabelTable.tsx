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

function filterData(data: Label[], search: string) {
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
  data: Label[],
  payload: { sortBy: keyof Label | null; reversed: boolean; search: string }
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
    name: "Server",
    description: "",
  },
  {
    id: 2,
    name: "Clients",
    description: "",
  },
  {
    id: 4,
    name: "APP",
    description: "APP",
  },
];

export function LabelTable() {
  const [search, setSearch] = useState("");
  const [sortedData, setSortedData] = useState(data);
  const [sortBy, setSortBy] = useState<keyof Label | null>(null);
  const [reverseSortDirection, setReverseSortDirection] = useState(false);

  const setSorting = (field: keyof Label) => {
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
      <MantineTable.Td>{row.description}</MantineTable.Td>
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
            <Th reversed={false} sorted={false} onSort={() => {}}>
              Description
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
