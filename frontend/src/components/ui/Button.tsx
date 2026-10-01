import type { ComponentProps, ReactNode } from "react";
import { Button as HeroButton, Spinner, buttonVariants } from "@heroui/react";
// twMerge, not `@/lib/utils` cn (plain clsx): a call site's className has to
// win over the button's own utilities when they touch the same property.
import { twMerge } from "tailwind-merge";

type HeroButtonProps = ComponentProps<typeof HeroButton>;

export type ButtonClassOptions = NonNullable<Parameters<typeof buttonVariants>[0]>;

/**
 * Button's look for an element that can't be a Button — a router `<Link>`
 * or a plain `<a>` styled as one. Same classes as `Button` (`.button`,
 * `.button--sm`, …), so the HeroUI 2 metric pins in globals.css apply to it
 * exactly as to a Button of the same variant and size. `className` is
 * merged after, and wins on conflicts.
 */
export function buttonClass(opts: ButtonClassOptions = {}, className?: string): string {
  return twMerge(buttonVariants(opts), className);
}

export interface ButtonProps extends Omit<HeroButtonProps, "children"> {
  children?: ReactNode;
  /** Rendered before the label; replaced by a spinner while `isLoading`. */
  startContent?: ReactNode;
  endContent?: ReactNode;
  /** HeroUI 3's `isPending`, plus the spinner HeroUI 2 drew for it. */
  isLoading?: boolean;
}

/**
 * HeroUI 3's Button, with the three HeroUI 2 affordances nearly every button
 * in the app uses: icon slots on either side of the label and a loading
 * state that swaps the leading icon for a spinner.
 */
export function Button({
  startContent,
  endContent,
  isLoading,
  children,
  ...props
}: ButtonProps) {
  return (
    <HeroButton isPending={isLoading} {...props}>
      {isLoading ? <Spinner size="sm" color="current" /> : startContent}
      {children}
      {endContent}
    </HeroButton>
  );
}
