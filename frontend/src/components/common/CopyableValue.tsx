import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { twMerge } from "tailwind-merge";

import { chipClass } from "@/components/common/Chip";
import i18n from "@/i18n";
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
 * The ONE copy rule (#205): a copyable value always carries this glyph.
 * When its text opens nothing, the whole value is the button (text, glyph,
 * chip) — `CopyableValue`, `CopyChip`, `CopyableBlock`. When the text opens a
 * page or is an editable field, the glyph alone is the button, in the row's
 * actions or the field's end slot. Never a "Copy" text button beside a value.
 */
export function CopyGlyph({ copied, size = 11, className = "" }: { copied: boolean; size?: number; className?: string }) {
  return copied ? (
    <Check size={size} className={"shrink-0 text-success " + className} aria-hidden />
  ) : (
    <Copy size={size} className={"shrink-0 opacity-50 transition-opacity group-hover/copy:opacity-100 " + className} aria-hidden />
  );
}

/**
 * The hint shown by the native tooltip. Deliberately NOT a HeroUI
 * `Tooltip`: with Show free the address table renders one row per
 * address of a /24 block, so a react-aria tooltip per IP and per MAC
 * would mean hundreds of extra overlay instances.
 */
function hint(kind: string, copied: boolean) {
  return copied ? i18n.t("layout:copy.copied") : i18n.t("layout:copy.clickToCopyKind", { kind });
}

interface CopyableValueProps {
  value: string;
  /** Names the value in the accessible label: "Copy IP 10.0.0.1". */
  kind?: string;
  /** Typography/color classes for the value — the call site keeps its look. */
  className?: string;
  /** The glyph's size: 11 in a table cell, larger next to a title. */
  glyphSize?: number;
  /** Wrap a long value (a title) instead of truncating it (a cell). */
  wrap?: boolean;
  /** A password or a token: kept out of the accessible label. */
  secret?: boolean;
  /** Custom rendering of the value; defaults to the raw `value`. */
  children?: ReactNode;
}

/**
 * A plain-text value (IP, MAC, hostname, a title) that copies itself on
 * click, its glyph after it. A real <button>, so it is keyboard reachable
 * and announced as an action.
 */
export function CopyableValue({ value, kind = i18n.t("layout:copy.value"), className = "", glyphSize = 11, wrap, secret, children }: CopyableValueProps) {
  const { copied, copy } = useCopyOnClick(value);

  return (
    <button
      type="button"
      onClick={copy}
      title={hint(kind, copied)}
      aria-label={secret ? i18n.t("layout:copy.copyKind", { kind }) : i18n.t("layout:copy.copyKindValue", { kind, value })}
      className={twMerge(
        "group/copy inline-flex max-w-full items-center gap-1.5 rounded text-left cursor-pointer hover:text-primary " +
          "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50 transition-colors",
        className
      )}
    >
      <span className={wrap ? "min-w-0 break-all" : "min-w-0 truncate"}>{children ?? value}</span>
      <CopyGlyph copied={copied} size={glyphSize} />
    </button>
  );
}

/** A mono chip that copies `value` (the site header's coordinates and
 *  public address): the whole chip is the button. */
export function CopyChip({ value, kind, children }: { value: string; kind: string; children?: ReactNode }) {
  const { copied, copy } = useCopyOnClick(value);
  return (
    <button
      type="button"
      onClick={copy}
      title={hint(kind, copied)}
      aria-label={copied ? i18n.t("layout:copy.kindCopied", { kind }) : i18n.t("layout:copy.copyKindValue", { kind, value })}
      className={chipClass({
        mono: true,
        className:
          "group/copy transition-colors hover:border-primary/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50",
      })}
    >
      {children ?? value}
      <CopyGlyph copied={copied} size={10} />
    </button>
  );
}

/** A multi-line value (an env block, recovery codes) that copies itself:
 *  the whole block is the button, the glyph in its top-right corner. */
export function CopyableBlock({ value, kind, className = "", children }: { value: string; kind: string; className?: string; children: ReactNode }) {
  const { copied, copy } = useCopyOnClick(value);
  return (
    <button
      type="button"
      onClick={copy}
      title={hint(kind, copied)}
      aria-label={copied ? i18n.t("layout:copy.kindCopied", { kind }) : i18n.t("layout:copy.copyKind", { kind })}
      className={twMerge(
        "group/copy relative block w-full cursor-pointer rounded-xl text-left transition-colors " +
          "hover:border-primary/40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50",
        className
      )}
    >
      {children}
      <span className="absolute right-2.5 top-2.5">
        <CopyGlyph copied={copied} size={13} />
      </span>
    </button>
  );
}
