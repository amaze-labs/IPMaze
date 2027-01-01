import { type ReactNode, useRef, useState } from "react";

import { useAuth } from "@/auth/AuthContext";
import { useTenant } from "@/auth/TenantContext";
import { TwoFactorNeeded } from "@/components/auth/TwoFactorNeeded";
import { WaitingForInvitation } from "@/components/auth/WaitingForInvitation";
import { WorkspaceChoice } from "@/components/auth/WorkspaceChoice";
import { WorkspacesNotLoaded } from "@/components/auth/WorkspacesNotLoaded";
import { FullPageSpinner } from "@/components/common/FullPageSpinner";
import { SettingsModal } from "@/components/layout/SettingsModal";
import { useWatchWorkspaces } from "@/lib/useWatchWorkspaces";

type Page = "app" | "choice" | "lockedOut" | "notLoaded" | "waiting" | "moving";

/**
 * The app needs a workspace, and an account may have none to open (#735): no
 * personal one and no tenant, or only tenants that ask for a two-factor it
 * doesn't have. It gets a page that says so, never an app whose every request
 * is refused.
 */
export function WorkspaceGate({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const { tenants, activeTenantId, hasPersonal, lockedOut, loadFailed } = useTenant();
  const [settings, setSettings] = useState<"profile" | "security" | null>(null);

  const next: Page = user?.needs_workspace_choice
    ? "choice"
    : hasPersonal || activeTenantId !== null
      ? "app"
      : lockedOut
        ? "lockedOut"
        : tenants.length > 0
          ? "moving"
          : loadFailed
            ? "notLoaded"
            : "waiting";
  // The page stays while its Settings are open: turning two-factor on there
  // opens the tenant at once, and the app would take the place of the dialog
  // still showing the recovery codes, which are shown only once.
  const held = useRef(next);
  if (settings === null) held.current = next;
  const page = held.current;

  useWatchWorkspaces(page !== "app" && settings === null);

  if (page === "app") return <>{children}</>;
  return (
    <>
      {page === "choice" && <WorkspaceChoice />}
      {page === "lockedOut" && <TwoFactorNeeded onSetUp={() => setSettings("security")} />}
      {page === "notLoaded" && <WorkspacesNotLoaded />}
      {page === "waiting" && <WaitingForInvitation onSettings={() => setSettings("profile")} />}
      {page === "moving" && <FullPageSpinner />}
      <SettingsModal
        isOpen={settings !== null}
        initialTab={settings ?? undefined}
        onClose={() => setSettings(null)}
      />
    </>
  );
}
