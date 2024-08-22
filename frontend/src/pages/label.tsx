import { AddNewLabelModal } from "../components/Modal/AddNewLabelModal";
import { AddNewVlanModal } from "../components/Modal/AddNewVlanModal";
import LabelTable from "../components/Table/LabelTable";

export default function LabelPage() {
  return (
    <>
      <p>Labels</p>
      <div style={{ marginBottom: "20px" }}>
        <AddNewLabelModal />
      </div>
      <LabelTable />
    </>
  );
}
