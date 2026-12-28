import { TriangleAlert, Zap } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { PoeNeed, PoeState } from "@/api/schemas";
import { Chip } from "@/components/common/Chip";
import { SelectInput, SelectItem, fieldLabel, fieldLabelSuffix } from "@/components/ui/fields";
import { ModalSection } from "@/components/ui/Modal";
import { poeLine, poeName, type PoeSupply } from "@/lib/poe";
import { cn } from "@/lib/utils";

/** What a device needs, beside its cable: amber once a port powers it, red
 *  when the port's standard is not enough, neutral while nothing does. */
export function PoeChip({ need, state }: { need: PoeNeed; state: PoeState | null | undefined }) {
  const { t } = useTranslation("common");
  const short = state === "short";
  const on = state === "powered";
  return (
    <Chip mono tone={short ? "danger" : on ? "warning" : "muted"} title={t("poe.needs", { need: poeName(need) })}>
      {short ? <TriangleAlert size={10} aria-hidden /> : <Zap size={10} aria-hidden fill={on ? "currentColor" : "none"} />}
      {poeName(need)}
    </Chip>
  );
}

const MARK: Record<PoeNeed, string> = { af: "", at: "+", bt3: "++", bt4: "++", passive: "P", unknown: "?" };

/** The PoE a port supplies, under its number on the front panel: a bolt, +
 *  and ++ for the higher standards, P passive, ? not recorded. Solid while
 *  it powers a device, red when that device needs more. `className` places
 *  it elsewhere (the legend). */
export function PoeStrip({
  supply,
  state,
  onCable = false,
  className,
}: {
  supply: PoeNeed;
  state?: PoeState | null;
  /** The cell is filled with its peer's colour, light in both themes. */
  onCable?: boolean;
  className?: string;
}) {
  const on = state === "powered" || state === "short";
  return (
    <span
      aria-hidden
      className={cn(
        "flex h-[14px] items-center justify-center gap-px font-mono text-[10px] font-bold leading-none",
        className ?? "absolute inset-x-0 bottom-0 rounded-b-[6px]",
        state === "powered" && "bg-neutral-900 text-amber-300",
        state === "short" && "bg-red-600 text-white",
        !on && (onCable ? "text-black/60" : "text-default-500 dark:text-default-400")
      )}
    >
      <Zap size={8} fill={on ? "currentColor" : "none"} strokeWidth={on ? 0 : 2.5} className="shrink-0" />
      {MARK[supply] && <span className="tracking-[-0.08em]">{MARK[supply]}</span>}
    </span>
  );
}

const STANDARDS = ["af", "at", "bt3", "bt4", "passive", "unknown"] as const satisfies readonly PoeNeed[];

/** The one PoE picker: what ports supply (with the watts of each standard)
 *  or, `need`, what a device takes. `null` = nothing picked yet. */
export function PoeSelect({
  value,
  onChange,
  need = false,
  standardOnly = false,
  short = false,
  ...rest
}: {
  value: PoeSupply | null;
  onChange: (value: PoeSupply) => void;
  need?: boolean;
  /** That there is PoE is said beside it: only which standard. */
  standardOnly?: boolean;
  /** The trigger says only the name, for a narrow row. */
  short?: boolean;
  "aria-label": string;
  id?: string;
  size?: "sm" | "md";
  isDisabled?: boolean;
  className?: string;
}) {
  const { t } = useTranslation("common");
  return (
    <SelectInput
      {...rest}
      value={value}
      onChange={(k) => {
        if (k != null) onChange(String(k) as PoeSupply);
      }}
      placeholder="—"
      renderValue={short && value ? () => (value === "none" ? t("poe.noPoe") : poeName(value)) : undefined}
    >
      {(standardOnly ? STANDARDS : (["none", ...STANDARDS] as const)).map((v) => (
        <SelectItem key={v} id={v} textValue={standardOnly && v === "unknown" ? t("poe.unrecorded") : poeLine(v, !need)} />
      ))}
    </SelectInput>
  );
}

/** "Power" in a device's editor: the PoE it needs. */
export function PoeNeedSection({ value, onChange, hint }: { value: PoeSupply; onChange: (value: PoeSupply) => void; hint: string }) {
  const { t } = useTranslation("common");
  return (
    <ModalSection icon={Zap} title={t("poe.power")}>
      <div>
        <label className={fieldLabel}>
          {t("poe.needed")} <span className={fieldLabelSuffix}>{t("poe.optional")}</span>
        </label>
        <PoeSelect need aria-label={t("poe.needed")} value={value} onChange={onChange} />
        <p className="mt-1.5 pl-1 text-[11px] text-default-500">{hint}</p>
      </div>
    </ModalSection>
  );
}
