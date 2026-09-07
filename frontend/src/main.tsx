import "@fontsource-variable/inter/index.css";
import "@fontsource-variable/jetbrains-mono/index.css";
import "@xyflow/react/dist/style.css";
// leaflet's CSS now lives in MiniMap.tsx so it ships with the lazy
// chunk, not the main bundle.
import "./styles/globals.css";

import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { HeroUIProvider } from "@heroui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { registerSW } from "virtual:pwa-register";

import App from "./App";
import { AuthProvider } from "./auth/AuthContext";
import { TenantProvider } from "./auth/TenantContext";
import { ThemeProvider } from "./theme/ThemeContext";
import { ErrorBoundary } from "./components/common/ErrorBoundary";

// Service worker registration. `autoUpdate` is set in vite.config.ts:
// a newer build of the SPA is fetched in the background. We turn off
// the implicit "activate on next navigation" and surface a banner
// (PwaUpdatePrompt) that asks the user explicitly — calling
// `updateSW(true)` triggers `skipWaiting` + reloads the page.
declare global {
  interface Window {
    __ipmazePwaUpdate?: () => void;
  }
}

const updateSW = registerSW({
  immediate: true,
  onNeedRefresh() {
    window.dispatchEvent(
      new CustomEvent("ipmaze:pwa-update-available"),
    );
  },
});
window.__ipmazePwaUpdate = () => {
  updateSW(true);
};

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      retry: 1,
      refetchOnWindowFocus: true,
    },
    mutations: { retry: 0 },
  },
});

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ThemeProvider>
      <HeroUIProvider>
        <ErrorBoundary>
          <QueryClientProvider client={queryClient}>
            <BrowserRouter>
              <AuthProvider>
                <TenantProvider>
                  <App />
                </TenantProvider>
              </AuthProvider>
            </BrowserRouter>
          </QueryClientProvider>
        </ErrorBoundary>
      </HeroUIProvider>
    </ThemeProvider>
  </React.StrictMode>
);
