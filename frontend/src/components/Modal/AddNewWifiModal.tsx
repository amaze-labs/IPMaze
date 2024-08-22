import { Select, TextInput, NumberInput, MultiSelect } from "@mantine/core";
import { BaseModal } from "./BaseModal";

export function AddNewWifiModal() {
  return (
    <BaseModal title="Add a new Wifi" buttonLabel="Add">
      <TextInput label="Wifi Name" placeholder="Name" />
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
      <MultiSelect
        placeholder="Band"
        label="Frequency Band"
        data={["2,4 Ghz", "5 Ghz", "6 Ghz"]}
      />
    </BaseModal>
  );
}
