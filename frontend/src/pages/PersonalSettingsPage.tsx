import { useEffect, useRef, useState } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { Spinner } from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Building2, Download, Home, KeyRound, Trash2, TriangleAlert } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import {
  closePersonalWorkspace,
  deletePersonalWorkspace,
} from "@/api/endpoints/workspace";
import { useAuth } from "@/auth/AuthContext";
import { useTenant } from "@/auth/TenantContext";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ConvertToTenantModal } from "@/components/layout/ConvertToTenantModal";
import { Button } from "@/components/ui/Button";
import { ModalSection, OnPageContext } from "@/components/ui/Modal";
import { WifiVaultSection } from "@/components/wifis/WifiVaultSection";
import { BackupSection } from "@/components/workspace/BackupSection";
import { WorkspacePanel, WorkspaceTabs } from "@/components/workspace/SettingsTabs";
import { usePageTitle } from "@/lib/pageTitle";

// What a tenant's page has that Personal can: no members, tokens of its own,
// audit log or two-factor policy.
const TABS = [
  { id: "backup", icon: Download },
  { id: "wifi", icon: KeyRound },
  { id: "danger", icon: TriangleAlert },
] as const;

/**
 * `/workspaces/personal` (#740): Personal's settings, the twin of a tenant's
 * page, opened from the switcher's "Manage workspace". "personal" is no tenant
 * id: it is never sent to the API.
 */
export function PersonalSettingsPage() {
  const { t } = useTranslation(["tenants", "common"]);
  const { activeTenantId, hasPersonal, setActiveTenant } = useTenant();
  const navigate = useNavigate();

  // The page and the sidebar show one workspace, as on a tenant's page: coming
  // here from a tenant moves to Personal, and switching while here opens the
  // other's page.
  const adopted = useRef(false);
  const lastScope = useRef(activeTenantId);
  useEffect(() => {
    if (hasPersonal && activeTenantId !== null && !adopted.current) setActiveTenant(null);
    adopted.current = true;
  }, [hasPersonal, activeTenantId, setActiveTenant]);
  useEffect(() => {
    if (lastScope.current === activeTenantId) return;
    lastScope.current = activeTenantId;
    if (activeTenantId) navigate(`/workspaces/${activeTenantId}`, { replace: true });
  }, [activeTenantId, navigate]);

  usePageTitle(t("common:entities.personal"), t("settings.title"));

  // No personal workspace (a link, or just removed or converted): the page of
  // the tenant in use, else the Home.
  if (!hasPersonal) {
    return <Navigate to={activeTenantId ? `/workspaces/${activeTenantId}` : "/"} replace />;
  }
  if (activeTenantId !== null) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner color="accent" size="lg" />
      </div>
    );
  }
  return <PersonalSettings />;
}

function PersonalSettings() {
  const { t } = useTranslation(["tenants", "common"]);
  const [params, setParams] = useSearchParams();
  const requested = params.get("tab");
  const selectedTab = TABS.some((tab) => tab.id === requested) ? requested! : "backup";

  return (
    <OnPageContext.Provider value={true}>
      <header className="min-w-0">
        <h1 className="text-2xl font-semibold tracking-tight">{t("common:entities.personal")}</h1>
        <p className="mt-1 text-sm text-default-500">{t("settings.title")}</p>
      </header>

      <WorkspaceTabs
        label={t("settings.tabsLabel")}
        tabs={TABS.map((tab) => ({ ...tab, label: t(`settings.tabs.${tab.id}`) }))}
        selectedKey={selectedTab}
        onSelectionChange={(key) => setParams(key === "backup" ? {} : { tab: key }, { replace: true })}>
        <WorkspacePanel id="backup" className="max-w-3xl">
          <BackupSection tenant={null} canImport />
        </WorkspacePanel>
        <WorkspacePanel id="wifi" className="max-w-3xl">
          <WifiVaultSection tenant={null} />
        </WorkspacePanel>
        <WorkspacePanel id="danger" className="max-w-3xl">
          <PersonalDanger />
        </WorkspacePanel>
      </WorkspaceTabs>
    </OnPageContext.Provider>
  );
}

/** Convert to a tenant, delete all the data, remove the empty workspace. */
function PersonalDanger() {
  const { t } = useTranslation(["tenants", "common"]);
  const { user, refresh } = useAuth();
  const { tenants, setActiveTenant } = useTenant();
  const queryClient = useQueryClient();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const [showConvert, setShowConvert] = useState(false);
  const strong = <span className="font-medium text-foreground" />;

  // `personal_workspace_empty` (#294) changes with the data, not with the
  // user: read it fresh each time the tab opens.
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const empty = user?.personal_workspace_empty ?? true;

  const deleteMutation = useMutation({
    mutationFn: deletePersonalWorkspace,
    onSuccess: () => {
      setDeleted(true);
      setTimeout(() => setDeleted(false), 2500);
      // Personal data is gone — every cached list/detail is stale.
      queryClient.invalidateQueries();
      void refresh(); // and Personal may now be removed (#735)
    },
    onSettled: () => setConfirmDelete(false),
  });

  const removeMutation = useMutation({
    mutationFn: closePersonalWorkspace,
    onSuccess: async () => {
      // Out of it before hearing it is gone; with no tenant to go to, the page
      // of an account with no workspace takes over (`WorkspaceGate`).
      const open = tenants.filter((tn) => !tn.mfa_blocked);
      const next = open.find((tn) => tn.id === user?.default_tenant_id) ?? open[0];
      if (next) setActiveTenant(next.id);
      await refresh();
    },
    // Somebody wrote in it meanwhile: the button follows.
    onError: () => void refresh(),
  });

  return (
    <>
      <ModalSection icon={Building2} title={t("personal.convertTitle")}>
        <p className="-mt-2 text-xs leading-relaxed text-default-500">{t("personal.convertHint")}</p>
        <Button
          variant="danger-soft"
          size="sm"
          className="self-start font-medium"
          startContent={<Building2 size={14} />}
          onPress={() => setShowConvert(true)}>
          {t("personal.convert")}
        </Button>
      </ModalSection>

      <ModalSection icon={Trash2} title={t("personal.delete")}>
        <p className="-mt-2 text-xs leading-relaxed text-default-500">
          <Trans t={t} i18nKey="personal.deleteHint" components={{ b: strong }} />
        </p>
        <Button
          variant="danger"
          size="sm"
          className="self-start font-medium"
          startContent={<Trash2 size={14} />}
          isLoading={deleteMutation.isPending}
          onPress={() => setConfirmDelete(true)}>
          {t("personal.delete")}
        </Button>
        {deleted && <p className="text-xs text-success">{t("personal.deleted")}</p>}
      </ModalSection>

      <ModalSection icon={Home} title={t("personal.remove")}>
        <p className="-mt-2 text-xs leading-relaxed text-default-500">
          {t(empty ? "personal.removeHint" : "personal.holdsData")}
        </p>
        <Button
          variant="danger-soft"
          size="sm"
          className="self-start font-medium"
          startContent={<Home size={14} />}
          isDisabled={!empty}
          isLoading={removeMutation.isPending}
          onPress={() => removeMutation.mutate()}>
          {t("personal.remove")}
        </Button>
      </ModalSection>

      <ConfirmDialog
        isOpen={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => deleteMutation.mutate()}
        title={t("personal.deleteTitle")}
        description={<Trans t={t} i18nKey="personal.deleteBody" components={{ b: strong }} />}
        confirmLabel={t("personal.deleteConfirm")}
        cancelLabel={t("common:actions.cancel")}
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMutation.isPending}
      />

      <ConvertToTenantModal isOpen={showConvert} onClose={() => setShowConvert(false)} />
    </>
  );
}
