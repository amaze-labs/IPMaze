import { TextInput } from "@mantine/core";
import { BaseModal } from "./BaseModal";

export function AddNewSiteModal() {
  return (
    <BaseModal title="Add a new site" buttonLabel="Add">
      <TextInput label="Site Name" placeholder="Name" />
      <TextInput label="Description" placeholder="Description" />
      <TextInput label="Full Address" placeholder="Address" />
    </BaseModal>
  );
}
