import { useTranslation } from "react-i18next";

import { UPLINK_KINDS, UPLINK_ROLES, type UplinkKind, type UplinkRole } from "@/api/schemas";
import { ModalSection } from "@/components/ui/Modal";
import { SelectInput, SelectItem, TextInput, ToggleSwitch, fieldLabel, fieldLabelSuffix } from "@/components/ui/fields";
import type { UplinkDraft } from "@/lib/uplinks";

/**
 * The "Internet line" section of a form (#361): a router's WAN port, or a
 * router host's interface (#597). One set of fields for both, held by the
 * form as an `UplinkDraft`; `none` says what an empty section means there.
 */
export function UplinkFields({
  value,
  onChange,
  none,
  isDisabled = false,
}: {
  value: UplinkDraft;
  onChange: (next: UplinkDraft) => void;
  none: string;
  isDisabled?: boolean;
}) {
  const { t } = useTranslation(["appliances", "common"]);
  const set = (patch: Partial<UplinkDraft>) => onChange({ ...value, ...patch });
  const optional = <span className={fieldLabelSuffix}>{t("portForm.optional")}</span>;
  const unit = <span className={fieldLabelSuffix}>Mbit/s</span>;

  return (
    <ModalSection
      title={t("portForm.uplink.title")}
      right={
        <ToggleSwitch size="sm" isSelected={value.recorded} onValueChange={(recorded) => set({ recorded })} isDisabled={isDisabled}>
          <span className="text-xs text-default-500">{t("portForm.uplink.record")}</span>
        </ToggleSwitch>
      }
    >
      {!value.recorded ? (
        <p className="text-xs text-default-500">{none}</p>
      ) : (
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className={fieldLabel}>{t("portForm.uplink.kind")}</label>
              <SelectInput
                aria-label={t("portForm.uplink.kind")}
                value={value.kind}
                onChange={(k) => k != null && set({ kind: String(k) as UplinkKind })}
              >
                {UPLINK_KINDS.map((k) => (
                  <SelectItem key={k} id={k} textValue={t(`common:uplink.kind.${k}`)} />
                ))}
              </SelectInput>
            </div>
            <div>
              <label className={fieldLabel}>{t("portForm.uplink.role")}</label>
              <SelectInput
                aria-label={t("portForm.uplink.role")}
                value={value.role}
                onChange={(r) => r != null && set({ role: String(r) as UplinkRole })}
              >
                {UPLINK_ROLES.map((r) => (
                  <SelectItem key={r} id={r} textValue={t(`common:uplink.role.${r}`)} />
                ))}
              </SelectInput>
            </div>
            <div>
              <label htmlFor="up-carrier" className={fieldLabel}>
                {t("portForm.uplink.carrier")} {optional}
              </label>
              <TextInput
                id="up-carrier"
                aria-label={t("portForm.uplink.carrier")}
                value={value.carrier}
                onChange={(e) => set({ carrier: e.target.value })}
                maxLength={120}
              />
            </div>
            <div>
              <label htmlFor="up-address" className={fieldLabel}>
                {t("portForm.uplink.address")} {optional}
              </label>
              <TextInput
                id="up-address"
                aria-label={t("portForm.uplink.address")}
                value={value.address}
                onChange={(e) => set({ address: e.target.value })}
                maxLength={49}
                inputClassName="font-mono"
                placeholder="203.0.113.8"
              />
            </div>
            <div>
              <label htmlFor="up-down" className={fieldLabel}>
                {t("portForm.uplink.download")} {unit}
              </label>
              <TextInput
                id="up-down"
                aria-label={t("portForm.uplink.download")}
                value={value.down}
                onChange={(e) => set({ down: e.target.value })}
                type="number"
                step="any"
                inputClassName="font-mono"
              />
            </div>
            <div>
              <label htmlFor="up-up" className={fieldLabel}>
                {t("portForm.uplink.upload")} {unit}
              </label>
              <TextInput
                id="up-up"
                aria-label={t("portForm.uplink.upload")}
                value={value.up}
                onChange={(e) => set({ up: e.target.value })}
                type="number"
                step="any"
                inputClassName="font-mono"
              />
            </div>
          </div>
          <p className="text-[11px] text-default-500 pl-1">{t("portForm.uplink.hint")}</p>
        </div>
      )}
    </ModalSection>
  );
}
