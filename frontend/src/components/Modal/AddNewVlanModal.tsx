import { Select, TextInput, NumberInput } from "@mantine/core";
import { BaseModal } from "./BaseModal";

export function AddNewVlanModal() {
  return (
    <BaseModal title="Add a new vlan" buttonLabel="Add">
      <TextInput label="VLAN Name" placeholder="Name" />
      <NumberInput label="VLAN ID" placeholder="ID" />
      <Select
        placeholder="Select a site"
        label="Site"
        data={["Azzate", "Cerro"]}
        defaultValue={"Azzate"}
      />
      <Select
        placeholder="Select a network"
        label="Network"
        data={["192.168.1.1/24", "172.16.1.1/26"]}
        defaultValue={"192.168.1.1/24"}
      />
    </BaseModal>
  );
}
