import { Suspense, lazy } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { Spinner } from "@heroui/react";

import { LoginPage } from "@/pages/LoginPage";
import { RegisterPage } from "@/pages/RegisterPage";
import { ForgotPasswordPage } from "@/pages/ForgotPasswordPage";
import { ConfirmEmailPage } from "@/pages/ConfirmEmailPage";
import { ResetPasswordPage } from "@/pages/ResetPasswordPage";
import { InvitePage } from "@/pages/InvitePage";
import { FoundPage } from "@/pages/FoundPage";
import { GapsPage } from "@/pages/GapsPage";
import { HomePage } from "@/pages/HomePage";
import { SitesPage } from "@/pages/SitesPage";
import { SiteDetailsPage } from "@/pages/SiteDetailsPage";
import { NetworksPage } from "@/pages/NetworksPage";
import { HostsPage } from "@/pages/HostsPage";
import { HostDetailsPage } from "@/pages/HostDetailsPage";
import { AppliancesPage } from "@/pages/AppliancesPage";
import { ApplianceDetailsPage } from "@/pages/ApplianceDetailsPage";
import { InLineDevicesPage } from "@/pages/InLineDevicesPage";
import { InLineDeviceDetailsPage } from "@/pages/InLineDeviceDetailsPage";
import { VipsPage } from "@/pages/VipsPage";
import { ClustersPage } from "@/pages/ClustersPage";
import { WifisPage } from "@/pages/WifisPage";
import { WifiDetailsPage } from "@/pages/WifiDetailsPage";
import { LabelsPage } from "@/pages/LabelsPage";
import { PersonalSettingsPage } from "@/pages/PersonalSettingsPage";
import { WorkspaceSettingsPage } from "@/pages/WorkspaceSettingsPage";
// Code-split: React Flow + elkjs are heavy and only this page needs them,
// so they ship in their own chunk instead of bloating the main bundle.
const InfrastructurePage = lazy(() =>
  import("@/pages/InfrastructurePage").then((m) => ({
    default: m.InfrastructurePage,
  }))
);
// Code-split: the Markdown parser is only for whoever reads the documentation.
const DocumentationPage = lazy(() =>
  import("@/pages/DocumentationPage").then((m) => ({ default: m.DocumentationPage }))
);
import { ProtectedRoute } from "@/auth/ProtectedRoute";
import { AppShell } from "@/components/layout/AppShell";

export default function App() {
  return (
    <>
      <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/confirm-email" element={<ConfirmEmailPage />} />
      <Route path="/invite" element={<InvitePage />} />
      <Route element={<ProtectedRoute><AppShell /></ProtectedRoute>}>
        <Route index element={<HomePage />} />
        <Route path="/sites" element={<SitesPage />} />
        <Route path="/sites/:siteId" element={<SiteDetailsPage />} />
        <Route path="/networks" element={<NetworksPage />} />
        <Route path="/networks/:networkId" element={<NetworksPage />} />
        <Route path="/hosts" element={<HostsPage />} />
        <Route path="/hosts/:hostId" element={<HostDetailsPage />} />
        <Route path="/appliances" element={<AppliancesPage />} />
        <Route path="/appliances/:applianceId" element={<ApplianceDetailsPage />} />
        <Route path="/in-line-devices" element={<InLineDevicesPage />} />
        <Route path="/in-line-devices/:deviceId" element={<InLineDeviceDetailsPage />} />
        <Route path="/vips" element={<VipsPage />} />
        <Route path="/vips/:vipId" element={<VipsPage />} />
        <Route path="/clusters" element={<ClustersPage />} />
        <Route path="/clusters/:clusterId" element={<ClustersPage />} />
        <Route path="/wifis" element={<WifisPage />} />
        <Route path="/wifis/:wifiId" element={<WifiDetailsPage />} />
        <Route path="/labels" element={<LabelsPage />} />
        <Route path="/labels/:labelId" element={<LabelsPage />} />
        {["/pages", "/pages/:pageId"].map((path) => (
          <Route
            key={path}
            path={path}
            element={
              <Suspense
                fallback={
                  <div className="flex items-center justify-center py-24">
                    <Spinner color="accent" size="lg" />
                  </div>
                }
              >
                <DocumentationPage />
              </Suspense>
            }
          />
        ))}
        <Route path="/found" element={<FoundPage />} />
        <Route path="/gaps" element={<GapsPage />} />
        <Route path="/workspaces/personal" element={<PersonalSettingsPage />} />
        <Route path="/workspaces/:tenantId" element={<WorkspaceSettingsPage />} />
        <Route
          path="/infrastructure"
          element={
            <Suspense
              fallback={
                <div className="flex items-center justify-center py-24">
                  <Spinner color="accent" size="lg" />
                </div>
              }
            >
              <InfrastructurePage />
            </Suspense>
          }
        />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </>
  );
}
