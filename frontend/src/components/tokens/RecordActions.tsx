import { useTranslation } from "react-i18next";

import type { TokenLimitArea } from "@/api/schemas";
import { ToggleSwitch } from "@/components/ui/fields";
import {
  does,
  hasArea,
  hasRecords,
  missingToCreate,
  setAction,
  type Catalogue,
  type Choice,
  type RecordAction,
} from "@/lib/tokenLimits";

interface Props {
  catalogue: Catalogue;
  choice: Choice;
  areas: TokenLimitArea[];
  onChange: (choice: Choice) => void;
}

/** The areas where there is something to create or delete, of the open ones. */
const openAreas = ({ catalogue, choice, areas }: Props) => areas.filter((a) => hasArea(choice, a) && hasRecords(catalogue, a));

/** One of the two switches, for the open ones among these areas. */
export function ActionToggle({ action, label, ...props }: Props & { action: RecordAction; label: string }) {
  const { catalogue, choice, onChange } = props;
  const open = openAreas(props);
  return (
    <ToggleSwitch
      size="sm"
      aria-label={label}
      isDisabled={open.length === 0}
      isSelected={open.length > 0 && open.every((a) => does(catalogue, choice, action, a))}
      onValueChange={(on) => onChange(setAction(catalogue, choice, action, open, on))}
    />
  );
}

/** Creating and deleting whole records (#688): neither follows from what the
 *  token writes, so each is said on its own. */
export function RecordActions(props: Props) {
  const { t } = useTranslation("tokenLimits");
  const { catalogue, choice, areas, onChange } = props;
  const open = openAreas(props);
  const missing = open.flatMap((a) => missingToCreate(catalogue, choice, a).map((p) => `${a}.${p}`));
  return (
    <div className="space-y-3">
      {(["create", "delete"] as const).map((action) => {
        const count = open.filter((a) => does(catalogue, choice, action, a)).length;
        return (
          <div key={action} className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="text-sm">{t(`records.${action}.title`)}</p>
              <p className="text-xs text-default-500">{t(`records.${action}.hint`)}</p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {count > 0 && count < open.length && <span className="text-[11px] text-default-500">{t("modes.mixed")}</span>}
              <ActionToggle
                action={action}
                label={t(`records.${action}.title`)}
                catalogue={catalogue}
                choice={choice}
                areas={areas}
                onChange={onChange}
              />
            </div>
          </div>
        );
      })}
      {missing.length > 0 && (
        <p role="status" className="text-xs text-warning">
          {t("records.missing")} <span className="break-words font-mono text-[11px]">{missing.join(", ")}</span>
        </p>
      )}
    </div>
  );
}
