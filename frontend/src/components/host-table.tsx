import React, { useState } from "react";
import {
  Table,
  TableHeader,
  TableColumn,
  TableBody,
  TableRow,
  TableCell,
  Pagination,
} from "@heroui/react";
import { GlobalContext } from "@/contexts/global-context";
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Button,
  useDisclosure,
} from "@heroui/react";
import { Host } from "@/types/interface";

export default function HostTable() {
  const { interfaces } = React.useContext(GlobalContext)!
  const { isOpen, onOpen, onOpenChange } = useDisclosure();
  const [selectedHost, setSelectedHost] = useState<Host|null>(null);
  console.log("Hosts:", interfaces);
  const [page, setPage] = React.useState(1);
  const rowsPerPage = 15;

  const pages = Math.ceil(interfaces.length / rowsPerPage);
  const items = React.useMemo(() => {
     const start = (page - 1) * rowsPerPage;
     const end = start + rowsPerPage;

     return interfaces.slice(start, end);
  }, [page, interfaces]);

  
  


  return (
    <>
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
          <TableColumn key="ip-address">IP ADDRESS</TableColumn>
          <TableColumn key="hostname">HOSTNAME</TableColumn>
          <TableColumn key="mac-address">MAC ADDRESS</TableColumn>
          <TableColumn key="isVirtual">VIRTUAL</TableColumn>
        </TableHeader>
        <TableBody items={items}>
          {(item) => (
            <TableRow
              onClick={() => { setSelectedHost(item.host); onOpen()}}
              key={item.mac}
              className="cursor-pointer hover:bg-secondary-50">
              <TableCell>{item.ip}</TableCell>
              <TableCell>{item.host.hostname}</TableCell>
              <TableCell>{item.mac}</TableCell>
              <TableCell>{item.isVirtual ? "Yes" : "No"}</TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
      <Modal backdrop={"blur"} isDismissable={false}  isOpen={isOpen} onOpenChange={onOpenChange}>
        <ModalContent>
          {(onClose) => (
            <>
              <ModalHeader className="flex flex-col gap-1">
                Host Details:
              </ModalHeader>
              <ModalBody>
                {selectedHost && (<>
                  <div className="flex items-center gap-1">
                    <h6 className="font-bold">Hostname:</h6>
                    <p>{selectedHost.hostname}</p>
                  </div>
                  <div className="flex items-center gap-1">
                    <h6 className="font-bold">Description:</h6>
                    <p>{selectedHost.description}</p>
                  </div>
                </>)}

              </ModalBody>
              <ModalFooter>
                <Button color="danger" variant="light" onPress={onClose}>
                  Close
                </Button>
              </ModalFooter>
            </>
          )}
        </ModalContent>
      </Modal>
    </>
  );
}
