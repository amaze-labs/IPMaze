import { createContext, useContext, type ReactNode } from "react";
import { Modal as HeroModal } from "@heroui/react";
import { X, type LucideIcon } from "lucide-react";

import { eyebrow, section } from "@/components/common/Section";

// twMerge, not `@/lib/utils` cn (plain clsx): a call site's className has to
// win over the wrapper's own defaults when they touch the same property.
import { twMerge as cn } from "tailwind-merge";

// Four widths, each with a reason, and the global search's own.
const WIDTH = {
  /** 448: questions, up to three fields. */
  sm: "sm:max-w-md",
  /** 576: short forms, one column. */
  md: "sm:max-w-xl",
  /** 768: two columns, one below 640. */
  lg: "sm:max-w-3xl",
  /** 1024: lists beside the fields, previews, the panel. */
  xl: "sm:max-w-5xl",
  search: "sm:max-w-[640px]",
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

// A `fit` card has no status bar above it: its header drops the safe-area
// padding the full-screen sheet needs.
const FitContext = createContext(false);

const HideCloseContext = createContext(false);

// The gutter is kept whether the body scrolls or not, and taken out of its
// end padding: the fields end on the footer's edge either way. Its width is
// the browser's (0 where scrollbars float over the page), so it is measured.
function holdGutter(el: HTMLElement | null) {
  el?.style.setProperty("--modal-gutter", `${el.offsetWidth - el.clientWidth}px`);
}

/**
 * The close button: a 14px glyph in a 32px target (40 on a phone). Whoever
 * places it sets `end` from `--close`, so the glyph, not the target, ends on
 * the modal's edge. `ModalHeader` draws it; a modal with no header does.
 */
export function ModalClose({ className }: { className?: string }) {
  if (useContext(HideCloseContext)) return null;
  return (
    <HeroModal.CloseTrigger
      className={cn(
        "absolute z-10 flex size-(--close) items-center justify-center bg-transparent text-default-400 [--close:2.5rem] hover:bg-foreground/[0.06] hover:text-foreground sm:[--close:2rem]",
        className
      )}
    >
      <X aria-hidden strokeWidth={1.75} className="size-3.5" />
    </HeroModal.CloseTrigger>
  );
}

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
  hideCloseButton = false,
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
            "h-[100dvh] max-h-[100dvh] max-w-none gap-0 rounded-none border border-foreground/[0.08] bg-content1/95 p-0 [--modal-edge:1.25rem] sm:h-auto sm:max-h-[85vh] sm:rounded-large sm:[--modal-edge:1.5rem]",
            fit && "max-sm:mx-4 max-sm:h-auto max-sm:max-h-[85dvh] max-sm:w-[calc(100%-2rem)] max-sm:rounded-large",
            WIDTH[size],
            className
          )}
        >
          {({ close }) => (
            <FitContext.Provider value={fit}>
              <HideCloseContext.Provider value={hideCloseButton}>
                {/* A modal opened from a page draws its own sections as a
                    modal's: context crosses the portal. */}
                <OnPageContext.Provider value={false}>
                  {typeof children === "function" ? children(close) : children}
                </OnPageContext.Provider>
              </HideCloseContext.Provider>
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
 * The header: an `icon` in a neutral box beside a sans `title` saying what the
 * modal does ("Edit port", "New network") over a muted `context` line naming
 * what it acts on ("sw-core · Port 1"). The title is prose, so it is never
 * mono; an identifier in the context line wraps itself in `font-mono`. No
 * eyebrow, no UUID: the ID and timestamps live on the page. The close button
 * sits on the title's line. `children` are for a header that is not a form's.
 */
export function ModalHeader({
  icon: Icon,
  title,
  context,
  className,
  children,
}: {
  icon?: LucideIcon;
  title?: ReactNode;
  context?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  const fit = useContext(FitContext);
  const hideClose = useContext(HideCloseContext);
  return (
    <HeroModal.Header
      className={cn(
        "flex flex-initial flex-row items-center gap-3 border-b border-foreground/[0.06] px-(--modal-edge) py-4",
        !fit && "pt-safe-modal sm:!pt-4",
        className
      )}
    >
      {Icon && (
        <span
          aria-hidden
          className="flex size-10 shrink-0 items-center justify-center rounded-[12px] border border-foreground/[0.08] text-default-500"
        >
          <Icon size={18} strokeWidth={1.75} />
        </span>
      )}
      <div className={cn("relative flex min-w-0 flex-1 flex-col gap-0.5", !hideClose && "pe-10")}>
        {title != null && <span className="min-w-0 break-words text-lg font-semibold leading-6">{title}</span>}
        {context != null && <span className="min-w-0 break-words text-[13px] font-normal leading-5 text-default-400">{context}</span>}
        {children}
        {/* 12px is the middle of the title's first line. */}
        <ModalClose className="end-[calc((14px-var(--close))/2)] top-[calc(12px-var(--close)/2)]" />
      </div>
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
      ref={holdGutter}
      className={cn(
        "m-0 flex flex-1 flex-col gap-3 pt-2 pb-5 ps-(--modal-edge) pe-[max(0px,calc(var(--modal-edge)-var(--modal-gutter,0px)))] text-base leading-normal text-foreground [scrollbar-gutter:stable]",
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
  // `m-0`: HeroUI puts 20px between body and footer, outside the scroller, so
  // a long form was cut short of the hairline. The body's own padding is the
  // space, and it scrolls with the content.
  return (
    <HeroModal.Footer
      className={cn(
        "m-0 flex flex-row justify-end gap-2 border-t border-foreground/[0.06] px-(--modal-edge) py-4",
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
 *  heading ("Addressing", "Location") behind the icon of what it holds. */
export function ModalSection({
  icon: Icon,
  title,
  right,
  className,
  children,
}: {
  icon?: LucideIcon;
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
        {/* One group: a long title wraps beside its icon, never under it. */}
        <div className="flex min-w-0 items-center gap-2">
          {Icon && <Icon aria-hidden size={14} strokeWidth={1.75} className="shrink-0 text-default-400" />}
          <h3 className={eyebrow}>{title}</h3>
        </div>
        {right != null && <div className="ml-auto">{right}</div>}
      </div>
      {children}
    </section>
  );
}

/** Two columns of a form, from 640px (`sm`) or 900px (`lg`); one below. The
 *  DOM order is the reading order on a phone: left, then right. */
export function ModalColumns({ at, className, children }: { at: "sm" | "lg"; className?: string; children: ReactNode }) {
  return (
    <div className={cn("grid grid-cols-1 items-start gap-5", at === "sm" ? "sm:grid-cols-2" : "min-[900px]:grid-cols-2", className)}>
      {children}
    </div>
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
