import { AddNewNetworkModal } from "../components/Modal/AddNewNetwork";
import NetworkTable from "../components/Table/NetworkTable";

export default function NetworkPage() {
  return (
    <>
      <p>Network</p>
      <div style={{ marginBottom: "20px" }}>
        <AddNewNetworkModal />
      </div>
      <NetworkTable />
    </>
  );
}
