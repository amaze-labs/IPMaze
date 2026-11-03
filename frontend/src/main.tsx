import "@fontsource-variable/inter/index.css";
import "@fontsource-variable/jetbrains-mono/index.css";
// leaflet's CSS now lives in MiniMap.tsx so it ships with the lazy
// chunk, not the main bundle.
import "./styles/globals.css";

import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toast } from "@heroui/react";
import { registerSW } from "virtual:pwa-register";

import App from "./App";
import { AuthProvider } from "./auth/AuthContext";
import { TenantProvider } from "./auth/TenantContext";
import { ThemeProvider } from "./theme/ThemeContext";
import { ErrorBoundary } from "./components/common/ErrorBoundary";
import { mutationCache } from "./lib/mutationErrors";

// Service worker registration. `registerType: "prompt"` in vite.config.ts:
// a newer build installs in the background and WAITS, the plugin fires
// `onNeedRefresh`, and we answer it ourselves with `updateSW(true)`,
// which posts SKIP_WAITING to the waiting worker and reloads once it
// takes control. The old worker keeps serving consistently until then —
// no session where the shell is new and the lazily-loaded chunks are
// still the old ones (#137). Nothing is asked of the user: the swap
// happens right away when the tab is in the background, otherwise it is
// deferred to the next visibility change so an in-progress form is never
// yanked away mid-edit.
const updateSW = registerSW({
  immediate: true,
  onNeedRefresh() {
    if (document.visibilityState === "hidden") {
      updateSW(true);
      return;
    }
    const onVisibilityChange = () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      updateSW(true);
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
  },
});

const queryClient = new QueryClient({
  // A failed mutation is a toast (#287), through this one handler.
  mutationCache,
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
      <ErrorBoundary>
        <QueryClientProvider client={queryClient}>
          <BrowserRouter>
            <AuthProvider>
              <TenantProvider>
                <App />
                <Toast.Provider placement="bottom end" />
              </TenantProvider>
            </AuthProvider>
          </BrowserRouter>
        </QueryClientProvider>
      </ErrorBoundary>
    </ThemeProvider>
  </React.StrictMode>
);
