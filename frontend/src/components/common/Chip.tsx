import type { HTMLAttributes } from "react";
import { twMerge } from "tailwind-merge";

/**
 * Fixed tones. The entity ones (`appliance`, `vip`, `lag`) are categorical
 * and never follow the accent; a cluster or label passes its own colour
 * object instead (`clusterColor(id)`, `labelColor(id)`).
 */
export type ChipTone = "neutral" | "muted" | "success" | "warning" | "danger" | "secondary" | "appliance" | "vip" | "lag";

const TONE: Record<ChipTone, string> = {
  neutral: "border-foreground/[0.08] text-default-500",
  muted: "border-foreground/[0.08] text-default-400",
  success: "border-success/35 bg-success/[0.08] text-success",
  warning: "border-warning/40 bg-warning/[0.08] text-warning",
  danger: "border-danger/40 bg-danger/10 text-danger",
  secondary: "border-secondary/30 bg-secondary/10 text-secondary",
  appliance: "border-appliance/35 bg-appliance/10 text-appliance",
  vip: "border-vip/35 bg-vip/10 text-vip",
  lag: "border-cyan-400/40 text-cyan-400",
};

/** A categorical colour (the shape `clusterColor` / `labelColor` return). */
export type ChipColor = { borderColor: string; color: string };

export interface ChipStyle {
  tone?: ChipTone | ChipColor;
  /** Monospace with tabular figures: names, addresses, counts. */
  mono?: boolean;
  /** Small caps at 10px: a kind, a role, a status. */
  uppercase?: boolean;
  /** A derived or mirrored fact, not a recorded one. */
  dashed?: boolean;
  className?: string;
}

/** The chip's classes, for an element that has to be something else (a
 *  copy button). `className` wins over the defaults. */
export function chipClass({ tone = "neutral", mono, uppercase, dashed, className }: ChipStyle = {}) {
  return twMerge(
    "inline-flex h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 text-[11px]",
    mono && "font-mono tabular-nums",
    uppercase && "text-[10px] font-medium uppercase tracking-wider",
    dashed && "border-dashed",
    typeof tone === "string" && TONE[tone],
    className
  );
}

/** One small rounded-full label: `rounded-full border px-2`, 11px (10px in
 *  `uppercase`), in a fixed tone or a categorical colour. */
export function Chip({
  tone = "neutral",
  mono,
  uppercase,
  dashed,
  className,
  style,
  ...rest
}: ChipStyle & Omit<HTMLAttributes<HTMLSpanElement>, "color">) {
  const colour = typeof tone === "object" ? { borderColor: tone.borderColor, color: tone.color, ...style } : style;
  return <span {...rest} className={chipClass({ tone, mono, uppercase, dashed, className })} style={colour} />;
}
