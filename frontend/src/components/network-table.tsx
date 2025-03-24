import React from "react";
import {
  Table,
  TableHeader,
  TableColumn,
  TableBody,
  TableRow,
  TableCell,
  Pagination,
  Progress,
} from "@heroui/react";
import { GlobalContext } from "@/contexts/global-context";
import { useNavigate } from "react-router-dom";

export default function NetworkTable() {
  const { networks, handleSelectedNetwork } = React.useContext(GlobalContext)!;

  console.log("Networks:", networks);
  const [page, setPage] = React.useState(1);
  const rowsPerPage = 5;
  let navigate = useNavigate();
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
      <TableBody items={items}>
        {(item) => (
          <TableRow
            onClick={() => {
              handleSelectedNetwork(item);
              navigate("/network");
            }}
            key={item.id}
            className="cursor-pointer hover:bg-secondary-50">
            <TableCell>{item.cidr}</TableCell>
            <TableCell>{item.description}</TableCell>
            <TableCell>{item.vlan.vlanId}</TableCell>
            <TableCell>{item.wifi.ssid}</TableCell>
            <TableCell>
              <Progress
                aria-label="Loading..."
                className="max-w-md"
                value={Math.floor(Math.random() * 100)}
              />
            </TableCell>
          </TableRow>
        )}
      </TableBody>
    </Table>
  );
}
