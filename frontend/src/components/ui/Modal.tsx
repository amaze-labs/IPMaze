import { createContext, useContext, type ReactNode } from "react";
import { Modal as HeroModal } from "@heroui/react";

import { eyebrow, section } from "@/components/common/Section";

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
  /** A short form (a port, a label, a connect): a card that sizes to its
   *  content on phones too, instead of a mostly empty full-screen sheet. */
  fit?: boolean;
  className?: string;
  /** A render function receives `close`, like HeroUI 2's ModalContent. */
  children: ReactNode | ((close: () => void) => ReactNode);
}

// A `fit` card has no status bar above it: its header and close button drop
// the safe-area padding the full-screen sheet needs.
const FitContext = createContext(false);

/**
 * The app's one modal shape: blurred backdrop, full-screen sheet on phones
 * (a card sized to its content with `fit`), a centred card from `sm` up,
 * header and footer ruled off a body that scrolls on its own.
 */
export function Modal({
  isOpen,
  onOpenChange,
  size = "md",
  isDismissable = true,
  isKeyboardDismissDisabled,
  hideCloseButton,
  "aria-label": ariaLabel,
  fit = false,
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
        className="w-full p-0 sm:p-4"
      >
        <HeroModal.Dialog
          aria-label={ariaLabel}
          className={cn(
            "h-[100dvh] max-h-[100dvh] gap-0 rounded-none border border-foreground/[0.08] bg-content1/95 p-0 sm:h-auto sm:max-h-[85vh] sm:rounded-large",
            fit && "max-sm:mx-4 max-sm:h-auto max-sm:max-h-[85dvh] max-sm:w-[calc(100%-2rem)] max-sm:rounded-large",
            WIDTH[size],
            className
          )}
        >
          {({ close }) => (
            <FitContext.Provider value={fit}>
              {!hideCloseButton && (
                <HeroModal.CloseTrigger
                  className={cn(
                    "absolute end-1 z-10 size-8 bg-transparent hover:bg-foreground/[0.06]",
                    fit ? "top-2" : "top-safe-modal sm:!top-2"
                  )}
                />
              )}
              {/* A modal opened from a page draws its own sections as a
                  modal's: context crosses the portal. */}
              <OnPageContext.Provider value={false}>
                {typeof children === "function" ? children(close) : children}
              </OnPageContext.Provider>
            </FitContext.Provider>
          )}
        </HeroModal.Dialog>
      </HeroModal.Container>
    </HeroModal.Backdrop>
  );
}

// HeroUI 2's slot defaults plus the app's standard modal rules. HeroUI 3 pads
// the dialog instead of the slots — which would push the header and footer
// rules in from the edges — and gives its body muted small text.

/**
 * The header: a sans `title` saying what the modal does ("Edit port", "New
 * network") over a muted `context` line naming what it acts on ("sw-core ·
 * Port 1"). The title is prose, so it is never mono; an identifier in the
 * context line wraps itself in `font-mono`. No eyebrow, no UUID: the ID and
 * timestamps live on the page. `children` are for a header that is not a
 * form's (Settings).
 */
export function ModalHeader({
  title,
  context,
  className,
  children,
}: {
  title?: ReactNode;
  context?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  const fit = useContext(FitContext);
  return (
    <HeroModal.Header
      className={cn(
        "flex flex-initial flex-row gap-0 border-b border-foreground/[0.06] px-6 py-4 text-[1.125rem] leading-7 font-semibold",
        fit ? "pt-3" : "pt-safe-modal sm:!pt-3",
        // Clear of the close button.
        title != null && "pe-12",
        className
      )}
    >
      {title != null ? (
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-lg font-semibold">{title}</span>
          {context != null && <span className="min-w-0 break-words text-[13px] font-normal leading-5 text-default-400">{context}</span>}
        </div>
      ) : (
        children
      )}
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

/** The footer: an `outline` Cancel, then a plain `primary` submit, no
 *  className on either. Delete is never here: it lives on the page. */
export function ModalFooter({
  className,
  children,
}: {
  className?: string;
  children?: ReactNode;
}) {
  const fit = useContext(FitContext);
  return (
    <HeroModal.Footer
      className={cn(
        "flex flex-row justify-end gap-2 border-t border-foreground/[0.06] px-6 py-4",
        fit ? "pb-3" : "pb-safe-modal sm:!pb-3",
        className
      )}
    >
      {children}
    </HeroModal.Footer>
  );
}

/** The box of a form modal's section, for one whose heading row is its own
 *  (a field that brings a Segmented with its eyebrow). */
export const modalSection = "flex flex-col gap-4 rounded-[18px] border border-foreground/[0.06] bg-background/60 p-4";

/** The same box on a page (#510, the workspace settings): a page `section`,
 *  so a section shared with a modal (the Wi-Fi vault) reads as the page's. */
const pageSection = `flex flex-col gap-4 p-5 ${section}`;

/** Set by a page that lays out `ModalSection`s; a modal leaves it false. */
export const OnPageContext = createContext(false);

/** A section of a form modal: the PanelLayoutModal box with an eyebrow
 *  heading ("Addressing", "Location"). */
export function ModalSection({
  title,
  right,
  className,
  children,
}: {
  title: ReactNode;
  /** A hint or a control, right-aligned on the heading row. */
  right?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const onPage = useContext(OnPageContext);
  return (
    <section className={cn(onPage ? pageSection : modalSection, className)}>
      <div className="-mb-1 flex flex-wrap items-center gap-2">
        <h3 className={eyebrow}>{title}</h3>
        {right != null && <div className="ml-auto">{right}</div>}
      </div>
      {children}
    </section>
  );
}

/** The one error line of a modal, above the footer. */
export function ModalError({ children, className }: { children?: ReactNode; className?: string }) {
  if (children == null || children === false || children === "") return null;
  return (
    <p role="alert" className={cn("text-sm text-danger", className)}>
      {children}
    </p>
  );
}
