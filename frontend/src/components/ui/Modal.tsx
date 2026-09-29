import type { ReactNode } from "react";
import { Modal as HeroModal } from "@heroui/react";

// twMerge, not `@/lib/utils` cn (plain clsx): a call site's className has to
// win over the wrapper's own defaults when they touch the same property.
import { twMerge as cn } from "tailwind-merge";

// HeroUI 2's `size` names, at the widths it gave them. HeroUI 3 stops at
// `lg`; the app's form modals go up to 5xl.
const WIDTH = {
  sm: "sm:max-w-sm",
  md: "sm:max-w-md",
  lg: "sm:max-w-lg",
  xl: "sm:max-w-xl",
  "2xl": "sm:max-w-2xl",
  "3xl": "sm:max-w-3xl",
  "4xl": "sm:max-w-4xl",
  "5xl": "sm:max-w-5xl",
} as const;

export interface ModalProps {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  size?: keyof typeof WIDTH;
  /** Clicking the backdrop closes the modal (default true). */
  isDismissable?: boolean;
  isKeyboardDismissDisabled?: boolean;
  hideCloseButton?: boolean;
  "aria-label"?: string;
  className?: string;
  /** A render function receives `close`, like HeroUI 2's ModalContent. */
  children: ReactNode | ((close: () => void) => ReactNode);
}

/**
 * The app's one modal shape: blurred backdrop, full-screen sheet on phones,
 * a centred card from `sm` up, header and footer ruled off a body that
 * scrolls on its own.
 */
export function Modal({
  isOpen,
  onOpenChange,
  size = "md",
  isDismissable = true,
  isKeyboardDismissDisabled,
  hideCloseButton,
  "aria-label": ariaLabel,
  className,
  children,
}: ModalProps) {
  return (
    <HeroModal.Backdrop
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      isDismissable={isDismissable}
      isKeyboardDismissDisabled={isKeyboardDismissDisabled}
      variant="blur"
      className="bg-background/70"
    >
      <HeroModal.Container
        placement="center"
        scroll="inside"
        className="w-full px-1 py-0 sm:p-4"
      >
        <HeroModal.Dialog
          aria-label={ariaLabel}
          className={cn(
            "h-[100dvh] max-h-[100dvh] gap-0 rounded-none border border-foreground/[0.08] bg-content1/95 p-0 sm:h-auto sm:max-h-[85vh] sm:rounded-large",
            WIDTH[size],
            className
          )}
        >
          {({ close }) => (
            <>
              {!hideCloseButton && (
                <HeroModal.CloseTrigger className="absolute end-1 top-safe-modal z-10 size-8 bg-transparent hover:bg-foreground/[0.06] sm:!top-2" />
              )}
              {typeof children === "function" ? children(close) : children}
            </>
          )}
        </HeroModal.Dialog>
      </HeroModal.Container>
    </HeroModal.Backdrop>
  );
}

// HeroUI 2's slot defaults plus the app's standard modal rules. HeroUI 3 pads
// the dialog instead of the slots — which would push the header and footer
// rules in from the edges — and gives its body muted small text. The header's
// line-height is absolute on purpose: HeroUI 2's `text-large` was, and the
// small eyebrow labels inside every header inherit it.
export function ModalHeader({
  className,
  children,
}: {
  className?: string;
  children?: ReactNode;
}) {
  return (
    <HeroModal.Header
      className={cn(
        "flex flex-initial flex-row gap-0 border-b border-foreground/[0.06] px-6 py-4 pt-safe-modal text-[1.125rem] leading-7 font-semibold sm:!pt-3",
        className
      )}
    >
      {children}
    </HeroModal.Header>
  );
}

export function ModalBody({
  className,
  children,
}: {
  className?: string;
  children?: ReactNode;
}) {
  return (
    <HeroModal.Body
      className={cn(
        "m-0 flex flex-1 flex-col gap-3 px-6 py-2 text-base leading-normal text-foreground",
        className
      )}
    >
      {children}
    </HeroModal.Body>
  );
}

export function ModalFooter({
  className,
  children,
}: {
  className?: string;
  children?: ReactNode;
}) {
  return (
    <HeroModal.Footer
      className={cn(
        "flex flex-row justify-end gap-2 border-t border-foreground/[0.06] px-6 py-4 pb-safe-modal sm:!pb-3",
        className
      )}
    >
      {children}
    </HeroModal.Footer>
  );
}
