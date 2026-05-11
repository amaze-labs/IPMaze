import { Navigate, Route, Routes } from "react-router-dom";

import { LoginPage } from "@/pages/LoginPage";
import { RegisterPage } from "@/pages/RegisterPage";
import { SitesPage } from "@/pages/SitesPage";
import { NetworksPage } from "@/pages/NetworksPage";
import { HostsPage } from "@/pages/HostsPage";
import { VipsPage } from "@/pages/VipsPage";
import { ClustersPage } from "@/pages/ClustersPage";
import { WifisPage } from "@/pages/WifisPage";
import { LabelsPage } from "@/pages/LabelsPage";
import { PlaceholderPage } from "@/pages/PlaceholderPage";
import { ProtectedRoute } from "@/auth/ProtectedRoute";
import { AppShell } from "@/components/layout/AppShell";

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route element={<ProtectedRoute><AppShell /></ProtectedRoute>}>
        <Route index element={<Navigate to="/sites" replace />} />
        <Route path="/sites" element={<SitesPage />} />
        <Route path="/networks" element={<NetworksPage />} />
        <Route path="/hosts" element={<HostsPage />} />
        <Route path="/vips" element={<VipsPage />} />
        <Route path="/clusters" element={<ClustersPage />} />
        <Route path="/wifis" element={<WifisPage />} />
        <Route path="/labels" element={<LabelsPage />} />
        <Route path="/settings" element={<PlaceholderPage title="Settings" />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
