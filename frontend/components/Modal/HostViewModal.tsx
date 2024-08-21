import { Host } from "../../types/host";
import { ViewBaseModal } from "./ViewBaseModal";
interface ModalProps {
  host?: Host | null;
}
export function HostViewModal({ host }: ModalProps) {
  return (
    <ViewBaseModal title="Host view">
      <h1>Ciao</h1>
    </ViewBaseModal>
  );
}
