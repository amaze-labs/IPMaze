import React from "react";
import {
  Table,
  TableHeader,
  TableColumn,
  TableBody,
  TableRow,
  TableCell,
  Pagination,
  getKeyValue,
  Progress,
} from "@heroui/react";
import { GlobalContext } from "@/context/global-context";
import { Network } from "@/types/network";

export default function NetworkTable() {
  const { networks } = React.useContext(GlobalContext) ?? { networks: [] };

  console.log("Networks:", networks);
  const [page, setPage] = React.useState(1);
  const rowsPerPage = 4;

  const pages = Math.ceil(networks.length / rowsPerPage);

  const items = React.useMemo(() => {
    const start = (page - 1) * rowsPerPage;
    const end = start + rowsPerPage;

    return networks.slice(start, end);
  }, [page, networks]);

  return (
    <Table
      removeWrapper
      aria-label="Example table with client side pagination"
      bottomContent={
        <div className="flex justify-center w-full">
          <Pagination
            isCompact
            showControls
            showShadow
            color="secondary"
            page={page}
            total={pages}
            onChange={(page) => setPage(page)}
          />
        </div>
      }
      classNames={{
        wrapper: "min-h-[222px]",
      }}>
      <TableHeader>
        <TableColumn key="name">CIDR</TableColumn>
        <TableColumn key="role">DESCRIPTION</TableColumn>
        <TableColumn key="vlanid">VLAN ID</TableColumn>
        <TableColumn key="ssid">SSID</TableColumn>
        <TableColumn key="utilization">UTILIZATION</TableColumn>
      </TableHeader>
      <TableBody>
        {networks.map((network: Network) => (
          <TableRow key={network.id}>
            <TableCell>{network.cidr}</TableCell>
            <TableCell>{network.description}</TableCell>
            <TableCell>{network.vlan.vlanId}</TableCell>
            <TableCell>{network.wifi.ssid}</TableCell>
            <TableCell>
              <Progress
                aria-label="Loading..."
                className="max-w-md"
                value={60}
              />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
      {/* <TableBody items={items}>
        {(item) => (
          <TableRow key={item.name}>
            {(columnKey) => (
              <TableCell>{getKeyValue(item, columnKey)}</TableCell>
            )}
          </TableRow>
        )}
      </TableBody> */}
    </Table>
  );
}
