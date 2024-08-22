import { Select, TextInput, NumberInput, MultiSelect } from "@mantine/core";
import { BaseModal } from "./BaseModal";

export function AddNewLabelModal({}) {
  return (
    <BaseModal title="Add a new label" buttonLabel="Add">
      <TextInput label="Name" placeholder="name" />
      <TextInput label="Description" placeholder="description" />
    </BaseModal>
  );
}
