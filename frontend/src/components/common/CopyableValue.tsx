import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Check } from "lucide-react";

import { copyToClipboard } from "@/lib/utils";

/** How long the "copied" affordance stays on screen, ms (same as UuidChip). */
const COPIED_MS = 1200;

/**
 * Copy-on-click plumbing for a single value.
 *
 * Exposed as a hook because the copy targets come in two shapes — a bare
 * text button and a HeroUI `Chip` rendered as a <button> — and nesting one inside
 * the other would produce a <button> in a <button>. Both shapes share
 * this state so the feedback timing and the event semantics stay
 * identical everywhere.
 */
export function useCopyOnClick(value: string) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );

  const copy = useCallback(
    async (e: React.MouseEvent) => {
      // Copy targets sit inside rows that navigate on click (address
      // table, hosts table) and sometimes inside a <form>, where a button's
      // default `type` would submit. Never let the click escape.
      e.preventDefault();
      e.stopPropagation();
      if (!value) return;
      if (await copyToClipboard(value)) {
        setCopied(true);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), COPIED_MS);
      }
    },
    [value]
  );

  return { copied, copy };
}

/**
 * The hint shown by the native tooltip. Deliberately NOT a HeroUI
 * `Tooltip`: with Show free the address table renders one row per
 * address of a /24 block, so a react-aria tooltip per IP and per MAC
 * would mean hundreds of extra overlay instances.
 */
function hint(kind: string, copied: boolean) {
  return copied ? "Copied to clipboard" : `Click to copy ${kind}`;
}

interface CopyableValueProps {
  value: string;
  /** Names the value in the accessible label: "Copy IP 10.0.0.1". */
  kind?: string;
  /** Typography/color classes for the value — the call site keeps its look. */
  className?: string;
  /** Custom rendering of the value; defaults to the raw `value`. */
  children?: ReactNode;
}

/**
 * A plain-text value (IP, MAC, …) that copies itself on click. Renders a
 * real <button> so it is keyboard reachable and announced as an action.
 */
export function CopyableValue({
  value,
  kind = "value",
  className = "",
  children,
}: CopyableValueProps) {
  const { copied, copy } = useCopyOnClick(value);

  return (
    <button
      type="button"
      onClick={copy}
      title={hint(kind, copied)}
      aria-label={`Copy ${kind} ${value}`}
      className={
        "inline-flex max-w-full items-center gap-1 rounded text-left " +
        "cursor-pointer hover:text-primary focus-visible:outline-none " +
        "focus-visible:ring-1 focus-visible:ring-primary/50 transition-colors " +
        className
      }
    >
      <span className="truncate">{children ?? value}</span>
      {copied && (
        <Check size={11} className="shrink-0 text-success" aria-hidden />
      )}
    </button>
  );
}
