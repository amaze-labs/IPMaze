import { Select, TextInput, NumberInput, MultiSelect } from "@mantine/core";
import { BaseModal } from "./BaseModal";

export function AddNewHostModal({}) {
  return (
    <BaseModal title="Add a new Host" buttonLabel="Add">
      <TextInput label="Hostname" placeholder="hostname" />
      <Select
        placeholder="Select a site"
        label="Site"
        data={["Azzate", "Cerro"]}
        defaultValue={"Azzate"}
      />
      <MultiSelect
        placeholder="Select labels"
        label="Labels"
        data={["Server", "Switch", "Router"]}
      />
    </BaseModal>
  );
}
