import { Globe } from "lucide-react";
import type { ReactNode, Ref } from "react";
import { useTranslation } from "react-i18next";

import { UPLINK_KINDS, UPLINK_ROLES, type UplinkKind, type UplinkRole } from "@/api/schemas";
import { PublicAddressesField, type PublicAddressesHandle } from "@/components/common/PublicAddressesField";
import { PathFields } from "@/components/inLine/PathFields";
import { ModalSection } from "@/components/ui/Modal";
import { SelectInput, SelectItem, TextInput, ToggleSwitch, fieldLabel, fieldLabelSuffix } from "@/components/ui/fields";
import type { UplinkDraft } from "@/lib/uplinks";

const NO_LINE = "none";

/**
 * The "Internet line" section of a form (#361): a router's WAN port, or a
 * host's interface connected directly to the Internet (#597). One set of
 * fields for both, held by the form as an `UplinkDraft`; `none` says what an
 * empty section means there.
 */
export function UplinkFields({
  value,
  onChange,
  none,
  noLine,
  children,
  fixed = false,
  isDisabled = false,
  siteId,
  uplinkId,
  from,
  addressesRef,
}: {
  value: UplinkDraft;
  onChange: (next: UplinkDraft) => void;
  none?: string;
  /** "No line" as a choice of the line type, in place of the header switch;
   *  `children` is what the section holds then. */
  noLine?: string;
  children?: ReactNode;
  /** There is a line to set up: nothing to switch off. */
  fixed?: boolean;
  isDisabled?: boolean;
  /** The router's site: what the addresses are checked against. */
  siteId: string | null | undefined;
  /** The line as recorded; none yet on a new one. */
  uplinkId?: string | null;
  /** The device the line lands on. Left out where a line passes through
   *  nothing: a cellular port is the modem itself (#749). */
  from?: string;
  /** The form's Save asks the field for what is still typed. */
  addressesRef?: Ref<PublicAddressesHandle>;
}) {
  const { t } = useTranslation(["appliances", "common"]);
  const set = (patch: Partial<UplinkDraft>) => onChange({ ...value, ...patch });
  const optional = <span className={fieldLabelSuffix}>{t("portForm.optional")}</span>;
  const unit = <span className={fieldLabelSuffix}>Mbit/s</span>;

  const kind = (
    <div>
      <label className={fieldLabel}>{t("portForm.uplink.kind")}</label>
      <SelectInput
        aria-label={t("portForm.uplink.kind")}
        value={value.recorded ? value.kind : NO_LINE}
        isDisabled={isDisabled}
        onChange={(k) => {
          if (k == null) return;
          set(k === NO_LINE ? { recorded: false } : { recorded: true, kind: String(k) as UplinkKind });
        }}
      >
        {[
          ...(noLine ? [<SelectItem key={NO_LINE} id={NO_LINE} textValue={noLine} />] : []),
          ...UPLINK_KINDS.map((k) => <SelectItem key={k} id={k} textValue={t(`common:uplink.kind.${k}`)} />),
        ]}
      </SelectInput>
    </div>
  );

  return (
    <ModalSection
      icon={Globe}
      title={t("portForm.uplink.title")}
      right={
        noLine || fixed ? undefined : (
          <ToggleSwitch size="sm" isSelected={value.recorded} onValueChange={(recorded) => set({ recorded })} isDisabled={isDisabled}>
            <span className="text-xs text-default-500">{t("portForm.uplink.record")}</span>
          </ToggleSwitch>
        )
      }
    >
      {!value.recorded ? (
        noLine ? (
          <div className="space-y-3">
            {kind}
            {children}
          </div>
        ) : (
          <p className="text-xs text-default-500">{none}</p>
        )
      ) : (
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {kind}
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
          <PublicAddressesField
            ref={addressesRef}
            on="line"
            value={value.addresses}
            onChange={(addresses) => set({ addresses })}
            recorded={value.had}
            siteId={siteId}
            self={{ uplinkId }}
            isDisabled={isDisabled}
          />
          {from !== undefined && (
            <PathFields line value={value.path} onChange={(path) => set({ path })} recorded={value.through} site={siteId ?? null} from={from} />
          )}
          <p className="text-[11px] text-default-500 pl-1">{t("portForm.uplink.hint")}</p>
        </div>
      )}
    </ModalSection>
  );
}
