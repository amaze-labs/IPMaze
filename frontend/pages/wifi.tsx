import { AddNewWifiModal } from "../components/Modal/AddNewWifiModal";
import { WifiTable } from "../components/Table/WifiTable";

export default function WifiPage() {
  return (
    <>
      <p>WIFI</p>
      <div style={{ marginBottom: "20px" }}>
        <AddNewWifiModal />
      </div>
      <WifiTable />
    </>
  );
}
