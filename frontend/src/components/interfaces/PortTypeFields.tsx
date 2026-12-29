import { useTranslation } from "react-i18next";

import { INTERFACE_MEDIA, portSpeedsFor, type InterfaceMedia, type PortSpeed } from "@/api/schemas";
import { fieldLabel, fieldLabelSuffix, SelectInput, SelectItem } from "@/components/ui/fields";

export interface PortTypeValue {
  media: InterfaceMedia | "";
  speed: PortSpeed | "";
}

/** The type and the speed of a host's network port (#726), side by side. A
 *  type lists only the speeds it runs at, and one picked over a speed it
 *  doesn't clears it: nothing is filled in for the user. `inline` leaves the
 *  labels out, as the new host's rows do. */
export function PortTypeFields({
  media,
  speed,
  onChange,
  inline,
  isDisabled,
  ariaPrefix,
}: PortTypeValue & {
  onChange: (value: PortTypeValue) => void;
  inline?: boolean;
  isDisabled?: boolean;
  /** Which row of a list this is, for a screen reader. */
  ariaPrefix?: string;
}) {
  const { t } = useTranslation(["hosts", "common", "appliances"]);
  const speeds = portSpeedsFor(media);
  const aria = (label: string) => (ariaPrefix ? `${ariaPrefix}, ${label}` : label);
  const mediaLabel = t("appliances:inspector.media");
  const speedLabel = t("ifaceForm.speed");
  const optional = <span className={fieldLabelSuffix}>{t("form.optional")}</span>;

  return (
    <div className="grid grid-cols-2 items-end gap-x-3 gap-y-1.5">
      <div className="min-w-0">
        {!inline && (
          <label className={fieldLabel}>
            {mediaLabel} {optional}
          </label>
        )}
        <SelectInput
          aria-label={aria(mediaLabel)}
          size={inline ? "sm" : undefined}
          value={media || null}
          onChange={(k) => {
            const next = (k == null ? "" : String(k)) as PortTypeValue["media"];
            onChange({ media: next, speed: speed && portSpeedsFor(next).includes(speed) ? speed : "" });
          }}
          isClearable
          isDisabled={isDisabled}
          placeholder={inline ? mediaLabel : "—"}
        >
          {INTERFACE_MEDIA.map((m) => (
            <SelectItem key={m} id={m} textValue={m} />
          ))}
        </SelectInput>
      </div>
      <div className="min-w-0">
        {!inline && (
          <label className={fieldLabel}>
            {speedLabel} {optional}
          </label>
        )}
        <SelectInput
          aria-label={aria(speedLabel)}
          size={inline ? "sm" : undefined}
          value={speed || null}
          onChange={(k) => onChange({ media, speed: (k == null ? "" : String(k)) as PortTypeValue["speed"] })}
          isClearable
          isDisabled={isDisabled || speeds.length === 0}
          placeholder={inline ? speedLabel : "—"}
        >
          {speeds.map((s) => (
            <SelectItem key={s} id={s} textValue={s} />
          ))}
        </SelectInput>
      </div>
      {!inline && (
        <p className="col-span-2 pl-1 text-[11px] text-default-500">
          {media && speeds.length > 0 ? t("ifaceForm.portSpeedsHint", { media }) : t("ifaceForm.portHint")}
        </p>
      )}
    </div>
  );
}
