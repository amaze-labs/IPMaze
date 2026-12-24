import type { ComponentProps } from "react";
import { CloseButton } from "@heroui/react";

import { Chip } from "@/components/common/Chip";
import { TextInput } from "@/components/ui/fields";

type InputProps = Pick<ComponentProps<typeof TextInput>, "id" | "placeholder" | "aria-label" | "isInvalid" | "errorMessage">;

/**
 * A list of short values typed one at a time: the chips, then the input that
 * adds one on Enter, on a comma or on leaving it. The owner reads and checks
 * the text; the DNS servers and the public addresses (#610) share it.
 */
export function ChipInput({
  values,
  draft,
  onDraftChange,
  onCommit,
  onRemove,
  removeLabel,
  disabled = false,
  ...input
}: InputProps & {
  values: string[];
  draft: string;
  onDraftChange: (text: string) => void;
  onCommit: () => void;
  onRemove: (value: string) => void;
  removeLabel: (value: string) => string;
  disabled?: boolean;
}) {
  return (
    <>
      {values.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {values.map((v) => (
            <Chip key={v} mono className={disabled ? "h-6" : "h-6 gap-0.5 pe-0.5 max-sm:h-10"}>
              {v}
              {!disabled && (
                <CloseButton
                  aria-label={removeLabel(v)}
                  onPress={() => onRemove(v)}
                  className="size-4 max-sm:size-10 bg-transparent text-current opacity-60 hover:opacity-100"
                />
              )}
            </Chip>
          ))}
        </div>
      )}

      <TextInput
        {...input}
        value={draft}
        isDisabled={disabled}
        inputClassName="font-mono"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck="false"
        onChange={(e) => onDraftChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === ",") {
            e.preventDefault();
            onCommit();
          }
        }}
        onBlur={() => {
          if (draft.trim()) onCommit();
        }}
      />
    </>
  );
}

/** A value one press away, under a chip input. */
export const chipPreset =
  "inline-flex items-center gap-1 rounded-full border border-foreground/[0.12] px-2.5 py-1 font-mono text-[11px] font-medium text-default-400 hover:text-link hover:border-primary/40 transition-colors";
