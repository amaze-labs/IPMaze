import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { AboutLine } from "@/components/common/AboutLine";
import { AuroraBackground } from "@/components/common/AuroraBackground";

/** The glass card every auth form and message sits in. */
export const authCard =
  "rounded-2xl bg-content1/70 border border-foreground/[0.08] backdrop-blur-2xl p-6 shadow-2xl shadow-background/40 ring-inner-soft";

/** The brand button: 52px, rounded, with the accent glow. Pass it as the
 *  `className` of a `Button`, or as the second argument of `buttonClass()`
 *  for a link that looks like one. */
export const authButton =
  "!rounded-2xl !h-[52px] shadow-glow font-semibold text-[15px]";

/** `authButton` without the glow, for the outline secondary action. */
export const authButtonPlain = "!rounded-2xl !h-[52px] font-semibold text-[15px]";

const WIDTH = { sm: "max-w-sm", md: "max-w-[460px]", lg: "max-w-[940px]" } as const;

interface AuthShellProps {
  /** The gradient heading under the logo. Omit it (with `subtitle`) for a
   *  bare column, as the connecting states use. */
  title?: ReactNode;
  subtitle?: ReactNode;
  /** `slide-up` for a page, `fade-in` for a transient state. */
  animation?: "slide-up" | "fade-in";
  /** The column: `sm` for a form, `md` for a page of text, `lg` for two cards. */
  width?: keyof typeof WIDTH;
  /** The version and the project's links under the content: login and register. */
  showAbout?: boolean;
  children: ReactNode;
}

/**
 * The one frame of the signed-out pages (#172), and of those shown in place
 * of the app: the dot-grid background, a centred column with vertical room so
 * a card never touches the edges of a short or landscape phone, and the brand
 * block — the pulsing logo, the gradient title and its subtitle.
 */
export function AuthShell({
  title,
  subtitle,
  animation = "slide-up",
  width = "sm",
  showAbout = false,
  children,
}: AuthShellProps) {
  const { t } = useTranslation("auth");
  return (
    <div className="relative min-h-dvh flex items-center justify-center px-4 py-10 overflow-hidden">
      <AuroraBackground />
      <div
        className={`relative w-full ${WIDTH[width]} ${
          animation === "fade-in" ? "animate-fade-in" : "animate-slide-up"
        }`}
      >
        {title != null && (
          <div className="flex flex-col items-center gap-4 mb-10">
            <div className="relative">
              <div className="absolute inset-0 rounded-2xl bg-gradient-primary blur-2xl opacity-70 animate-pulse-glow" />
              <img
                src="/logo.svg"
                alt={t("logoAlt")}
                className="relative w-14 h-14 rounded-2xl object-cover shadow-lg shadow-primary/40 ring-inner-soft"
              />
            </div>
            <div className="text-center">
              <h1 className="text-2xl font-semibold tracking-tight bg-gradient-text bg-clip-text text-transparent">
                {title}
              </h1>
              {subtitle != null && (
                <p className="text-sm text-default-500 mt-1.5">{subtitle}</p>
              )}
            </div>
          </div>
        )}
        {children}
        {showAbout && <AboutLine className="mt-8" />}
      </div>
    </div>
  );
}

/** The spinner card shown while the auth config loads (or the backend is
 *  unreachable), and while an OIDC silent sign-in redirects. */
export function AuthConnecting({ label }: { label: string }) {
  return (
    <AuthShell animation="fade-in">
      <div
        className={`${authCard} h-[260px] flex flex-col items-center justify-center gap-3`}
      >
        <div className="h-8 w-8 rounded-full border-2 border-default-300 border-t-primary animate-spin" />
        <span className="text-xs text-default-500 uppercase tracking-[0.18em]">
          {label}
        </span>
      </div>
    </AuthShell>
  );
}
