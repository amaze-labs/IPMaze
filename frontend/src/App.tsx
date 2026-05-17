import { lazy, Suspense } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { Spinner } from "@heroui/react";

import { LoginPage } from "@/pages/LoginPage";
import { ProtectedRoute } from "@/auth/ProtectedRoute";
import { AppShell } from "@/components/layout/AppShell";
import { PwaUpdatePrompt } from "@/components/common/PwaUpdatePrompt";

// All page modules use *named* exports (e.g. `export function SitesPage`),
// so the `.then(m => ({ default: m.X }))` shim is needed — `React.lazy`
// expects a module with a `default` export.
//
// `LoginPage` is kept eagerly imported above: it's the very first thing
// an unauthenticated user sees, and a Suspense fallback on the auth
// boundary would visibly tax TTFB on cold loads. Every other page is
// behind the `ProtectedRoute` Suspense boundary, so the auth bounce
// already covers the loader.
const RegisterPage = lazy(() =>
  import("@/pages/RegisterPage").then((m) => ({ default: m.RegisterPage }))
);
const SitesPage = lazy(() =>
  import("@/pages/SitesPage").then((m) => ({ default: m.SitesPage }))
);
const SiteDetailsPage = lazy(() =>
  import("@/pages/SiteDetailsPage").then((m) => ({ default: m.SiteDetailsPage }))
);
const NetworksPage = lazy(() =>
  import("@/pages/NetworksPage").then((m) => ({ default: m.NetworksPage }))
);
const NetworkDetailsPage = lazy(() =>
  import("@/pages/NetworkDetailsPage").then((m) => ({
    default: m.NetworkDetailsPage,
  }))
);
const HostsPage = lazy(() =>
  import("@/pages/HostsPage").then((m) => ({ default: m.HostsPage }))
);
const HostDetailsPage = lazy(() =>
  import("@/pages/HostDetailsPage").then((m) => ({ default: m.HostDetailsPage }))
);
const VipsPage = lazy(() =>
  import("@/pages/VipsPage").then((m) => ({ default: m.VipsPage }))
);
const VipDetailsPage = lazy(() =>
  import("@/pages/VipDetailsPage").then((m) => ({ default: m.VipDetailsPage }))
);
const ClustersPage = lazy(() =>
  import("@/pages/ClustersPage").then((m) => ({ default: m.ClustersPage }))
);
const ClusterDetailsPage = lazy(() =>
  import("@/pages/ClusterDetailsPage").then((m) => ({
    default: m.ClusterDetailsPage,
  }))
);
const WifisPage = lazy(() =>
  import("@/pages/WifisPage").then((m) => ({ default: m.WifisPage }))
);
const LabelsPage = lazy(() =>
  import("@/pages/LabelsPage").then((m) => ({ default: m.LabelsPage }))
);

// Minimal centered spinner used as the Suspense fallback for every
// lazy-loaded page. `min-h-[50vh]` keeps the spinner anchored below
// the AppShell header on first paint so the page chrome doesn't
// reflow when the chunk resolves.
function PageSpinner() {
  return (
    <div className="flex items-center justify-center min-h-[50vh]">
      <Spinner size="md" color="primary" aria-label="Loading page" />
    </div>
  );
}

export default function App() {
  return (
    <>
      <PwaUpdatePrompt />
      <Suspense fallback={<PageSpinner />}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route element={<ProtectedRoute><AppShell /></ProtectedRoute>}>
            <Route index element={<Navigate to="/sites" replace />} />
            <Route path="/sites" element={<SitesPage />} />
            <Route path="/sites/:siteId" element={<SiteDetailsPage />} />
            <Route path="/networks" element={<NetworksPage />} />
            <Route path="/networks/:networkId" element={<NetworkDetailsPage />} />
            <Route path="/hosts" element={<HostsPage />} />
            <Route path="/hosts/:hostId" element={<HostDetailsPage />} />
            <Route path="/vips" element={<VipsPage />} />
            <Route path="/vips/:vipId" element={<VipDetailsPage />} />
            <Route path="/clusters" element={<ClustersPage />} />
            <Route path="/clusters/:clusterId" element={<ClusterDetailsPage />} />
            <Route path="/wifis" element={<WifisPage />} />
            <Route path="/labels" element={<LabelsPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </>
  );
}
