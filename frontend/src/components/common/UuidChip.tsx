import { useState } from "react";
import { Chip } from "@heroui/react";
import { Check, Copy } from "lucide-react";
import { useTranslation } from "react-i18next";
import { copyToClipboard, formatUuid } from "@/lib/utils";
import { Tooltip } from "@/components/ui/Tooltip";

interface UuidChipProps {
  value: string;
  label?: string;
  /** Whether to truncate the UUID display. Default: true */
  truncate?: boolean;
}

export function UuidChip({ value, label, truncate = true }: UuidChipProps) {
  const { t } = useTranslation("layout");
  const [copied, setCopied] = useState(false);

  const onClick = async (e: React.MouseEvent) => {
    // Without these, when the chip lives inside a <form> the click would
    // trigger the form's submit (default `type` of <button> is "submit").
    e.preventDefault();
    e.stopPropagation();
    const ok = await copyToClipboard(value);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    }
  };

  return (
    <Tooltip
      content={
        <div className="px-1 py-0.5">
          <div className="font-mono text-xs">{value}</div>
          <div className="text-[10px] text-default-500 mt-0.5">
            {copied ? t("copy.copied") : t("copy.clickToCopy")}
          </div>
        </div>
      }
      delay={400}
      placement="top"
    >
      <Chip<"button">
        render={(props) => <button {...props} />}
        type="button"
        onClick={onClick}
        size="sm"
        variant="soft"
        className="h-7 gap-0 rounded-full cursor-pointer bg-foreground/[0.04] border border-foreground/[0.06] hover:bg-foreground/[0.07] hover:border-primary/40 transition-colors"
      >
        <span className="ml-2 text-[9px] uppercase tracking-[0.18em] text-default-400 font-medium">
          {label ?? t("copy.id")}
        </span>
        <Chip.Label className="font-mono text-[11px] px-1 text-foreground">
          {truncate ? formatUuid(value) : value}
        </Chip.Label>
        {copied ? (
          <Check size={12} className="mr-2 text-success" />
        ) : (
          <Copy size={12} className="mr-2 text-default-400" />
        )}
      </Chip>
    </Tooltip>
  );
}
