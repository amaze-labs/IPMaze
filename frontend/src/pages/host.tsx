import { AddNewHostModal } from "../components/Modal/AddNewHostModal";
import { HostTable } from "../components/Table/HostTable";

export default function HostPage() {
  return (
    <>
      <p>Hosts</p>
      <div style={{ marginBottom: "20px" }}>
        <AddNewHostModal />
      </div>
      <HostTable />
    </>
  );
}
