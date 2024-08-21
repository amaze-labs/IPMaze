import { Select, TextInput, NumberInput, MultiSelect } from "@mantine/core";
import { BaseModal } from "./BaseModal";

export function AddNewNetworkModal() {
  return (
    <BaseModal title="Add a new Network" buttonLabel="Add">
      <TextInput label="Subnet" placeholder="Subnet" />
      <Select label="VLAN ID" placeholder="VLAN ID" data={["1", "2", "3"]} />
      <Select
        label="Site"
        placeholder="Select a site"
        data={["Azzate", "Cerro"]}
        defaultValue={"Azzate"}
      />
      <Select
        label="Wifi"
        placeholder="Select a wifi"
        data={["Wifi-Guest", "Wifi-Internal"]}
        defaultValue={"Wifi-Guest"}
      />
      <TextInput label="DHCP Range" placeholder="DHCP Range" />
      <TextInput label="Gateway" placeholder="Gateway" />
      <TextInput label="description" placeholder="description" />
    </BaseModal>
  );
}
