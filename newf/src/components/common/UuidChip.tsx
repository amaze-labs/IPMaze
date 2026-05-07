import { useState } from "react";
import { Chip, Tooltip } from "@heroui/react";
import { Check, Copy } from "lucide-react";
import { copyToClipboard, formatUuid } from "@/lib/utils";

interface UuidChipProps {
  value: string;
  label?: string;
  /** Whether to truncate the UUID display. Default: true */
  truncate?: boolean;
}

export function UuidChip({ value, label = "id", truncate = true }: UuidChipProps) {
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
            {copied ? "Copied to clipboard" : "Click to copy"}
          </div>
        </div>
      }
      delay={400}
      radius="md"
      placement="top"
      classNames={{ content: "bg-content1/95 border border-foreground/[0.08]" }}
    >
      <Chip
        as="button"
        type="button"
        onClick={onClick}
        size="sm"
        radius="full"
        startContent={
          <span className="ml-2 text-[9px] uppercase tracking-[0.18em] text-default-400 font-medium">
            {label}
          </span>
        }
        endContent={
          copied ? (
            <Check size={12} className="mr-2 text-success" />
          ) : (
            <Copy size={12} className="mr-2 text-default-400" />
          )
        }
        classNames={{
          base: "h-7 cursor-pointer bg-foreground/[0.04] border border-foreground/[0.06] hover:bg-foreground/[0.07] hover:border-primary/40 transition-colors",
          content: "font-mono text-[11px] px-1 text-foreground",
        }}
      >
        {truncate ? formatUuid(value) : value}
      </Chip>
    </Tooltip>
  );
}
