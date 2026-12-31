import { useTranslation } from "react-i18next";

import type { TenantMember } from "@/api/schemas";
import { SelectInput, SelectItem } from "@/components/ui/fields";
import { memberName } from "@/lib/memberRole";

interface NewOwnerSelectProps {
  members: TenantMember[];
  value: string | null;
  onChange: (userId: string | null) => void;
  isDisabled?: boolean;
  className?: string;
}

/** Who becomes an owner of a workspace: a member who isn't one yet (#738). */
export function NewOwnerSelect({ members, value, onChange, isDisabled, className }: NewOwnerSelectProps) {
  const { t } = useTranslation("tenants");
  return (
    <SelectInput
      label={t("settings.owner.new")}
      placeholder={t("settings.owner.choose")}
      className={className}
      value={value}
      onChange={(k) => onChange(k as string | null)}
      isDisabled={isDisabled}
    >
      {members
        .filter((m) => !m.is_owner)
        .map((m) => (
          <SelectItem
            key={m.user_id}
            id={m.user_id}
            textValue={memberName(m)}
            description={`@${m.username} · ${t(`roles.${m.role}`)}`}
          >
            {memberName(m)}
          </SelectItem>
        ))}
    </SelectInput>
  );
}
