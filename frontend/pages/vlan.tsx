import { AddNewVlanModal } from "../components/Modal/AddNewVlanModal";
import VlanTable from "../components/Table/VlanTable";


export default function VlansPage() {
  return (
    <>
      <p>VLANs</p>
      <div style={{ marginBottom: "20px" }}>
        <AddNewVlanModal />
      </div>
      <VlanTable />
    </>
  );
}
