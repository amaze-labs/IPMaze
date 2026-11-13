import { Component, ReactNode } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";

import { Button } from "@/components/ui/Button";
import i18n from "@/i18n";

type Props = {
  children: ReactNode;
  /** The boundary clears itself when this changes (the page one: the location). */
  resetKey?: unknown;
  /** Replaces the card (the Infrastructure canvas draws its own). */
  fallback?: (error: Error) => ReactNode;
  /** Root: the card fills the screen. Page: it sits in the content column. */
  page?: boolean;
};
type State = { error: Error | null };

/**
 * Error boundary. React's class component contract is still the only way to
 * catch render-time errors in React 19 — there's no hooks equivalent for
 * `componentDidCatch` / `getDerivedStateFromError`. It wraps the entire app
 * once in `main.tsx` (the last resort), the page in `AppShell` (#382: a page
 * crash keeps the sidebar, and navigating away clears it) and the
 * Infrastructure canvas.
 *
 * `reset()` clears the captured error so the user can retry without a full
 * reload (useful when the underlying query / state has been corrected).
 * The Reload button is the escape hatch for cases where the in-memory
 * state itself is the cause.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    // eslint-disable-next-line no-console
    console.error("[ErrorBoundary]", error, info);
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && !Object.is(prev.resetKey, this.props.resetKey)) this.reset();
  }

  reset = () => this.setState({ error: null });

  render() {
    if (!this.state.error) return this.props.children;
    if (this.props.fallback) return this.props.fallback(this.state.error);
    return (
      <div className={this.props.page ? "flex justify-center py-10" : "min-h-dvh flex items-center justify-center p-6 bg-background"}>
        <div className="max-w-md w-full bg-content1/60 border border-foreground/[0.08] rounded-2xl p-6 flex flex-col gap-3">
          <div className="flex items-center gap-2 text-danger">
            <AlertTriangle size={18} />
            <span className="font-mono text-sm uppercase tracking-[0.18em]">
              {i18n.t("layout:errorBoundary.title")}
            </span>
          </div>
          <p className="text-sm text-default-500">
            {i18n.t("layout:errorBoundary.body")}
          </p>
          <pre className="text-[11px] font-mono text-default-400 bg-foreground/[0.04] rounded-lg p-3 overflow-x-auto">
            {this.state.error.message}
          </pre>
          <div className="flex gap-2 pt-1">
            <Button
              size="sm"
              variant="tertiary"
              startContent={<RotateCcw size={14} />}
              onPress={this.reset}
            >
              {i18n.t("common:actions.retry")}
            </Button>
            <Button
              size="sm"
              variant="primary"
              onPress={() => window.location.reload()}
            >
              {i18n.t("layout:errorBoundary.reload")}
            </Button>
          </div>
        </div>
      </div>
    );
  }
}
