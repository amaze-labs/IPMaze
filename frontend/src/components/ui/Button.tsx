import type { ComponentProps, ReactNode } from "react";
import { Button as HeroButton, Spinner } from "@heroui/react";

type HeroButtonProps = ComponentProps<typeof HeroButton>;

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
