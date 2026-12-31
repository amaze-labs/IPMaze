import "@fontsource-variable/inter/index.css";
import "@fontsource-variable/jetbrains-mono/index.css";
// leaflet's CSS now lives in MiniMap.tsx so it ships with the lazy
// chunk, not the main bundle.
import "./styles/globals.css";

import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toast } from "@heroui/react";
import { registerSW } from "virtual:pwa-register";

import App from "./App";
import { AuthProvider } from "./auth/AuthContext";
import { TenantProvider } from "./auth/TenantContext";
import { WifiVaultProvider } from "./auth/WifiVaultContext";
import { ThemeProvider } from "./theme/ThemeContext";
import { ErrorBoundary } from "./components/common/ErrorBoundary";
import { refreshCountsAfterWrites } from "./lib/counts";
import { mutationCache } from "./lib/mutationErrors";
import { initI18n } from "./i18n";
import { whenSafeToReload } from "./lib/updateGate";
import { LanguageRoot } from "./i18n/LanguageRoot";

// Service worker registration. `registerType: "prompt"` in vite.config.ts:
// a newer build installs in the background and WAITS, the plugin fires
// `onNeedRefresh`, and we answer it ourselves with `updateSW(true)`,
// which posts SKIP_WAITING to the waiting worker; once it takes control the
// plugin calls `onNeedReload`. The old worker keeps serving consistently
// until then — no session where the shell is new and the lazily-loaded
// chunks are still the old ones (#137). Nothing is asked of the user: both
// steps go through `whenSafeToReload` (lib/updateGate.ts, #468), which never
// reloads while a dialog is open and otherwise waits for the tab to be
// hidden, idle, or freshly loaded.
//
// Two gaps closed by #298. The browser looks for a new worker only on a full
// load (or its own ~24 h check), and the SPA never reloads, so an open tab
// would never see a new image: we ask every 5 minutes and when the tab comes
// back. And a refresh right after a pull draws the OLD shell from the
// precache and only then finds the new worker: one found before the first
// click or key press (and within 30 s of the load) is applied at once —
// nothing can be lost yet.
const UPDATE_CHECK_MS = 5 * 60_000;

const updateSW = registerSW({
  immediate: true,
  onNeedRefresh() {
    whenSafeToReload(() => void updateSW(true));
  },
  // Another tab's update (or ours) took control: reload, at a safe moment.
  onNeedReload() {
    whenSafeToReload(() => window.location.reload());
  },
  onRegisteredSW(_swUrl, registration) {
    if (!registration) return;
    // A fetch of sw.js (no-cache, a few KB); the precache manifest inside it
    // changes with every build, so any new image is seen.
    const check = () => {
      if (document.visibilityState !== "visible" || !navigator.onLine) return;
      if (registration.installing) return;
      registration.update().catch(() => {
        /* offline or the server is restarting: the next check retries */
      });
    };
    setInterval(check, UPDATE_CHECK_MS);
    document.addEventListener("visibilitychange", check);
  },
});

// "always" (#537): by default TanStack Query PAUSES everything while the
// browser says it is offline, so `apiFetch` never runs — the offline copy is
// never read, and a write waits in silence instead of failing. `apiFetch`
// decides what no network means. "always" also turns `refetchOnReconnect`
// off, hence the explicit value: back online, what came from the copy is
// replaced even when it is not stale yet.
// The manager assumes "online" until an event says otherwise: an app opened
// offline would miss the reconnection.
onlineManager.setOnline(navigator.onLine);

const queryClient = new QueryClient({
  // A failed mutation is a toast (#287), through this one handler.
  mutationCache,
  defaultOptions: {
    queries: {
      networkMode: "always",
      refetchOnReconnect: "always",
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      retry: 1,
      refetchOnWindowFocus: true,
    },
    mutations: { networkMode: "always", retry: 0 },
  },
});

refreshCountsAfterWrites(queryClient);

// The language is applied before the first paint (#330), so a page never
// flashes English first.
void initI18n().finally(() => ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ThemeProvider>
      <ErrorBoundary>
        <QueryClientProvider client={queryClient}>
          <BrowserRouter>
            <AuthProvider>
              <TenantProvider>
                <WifiVaultProvider>
                  <LanguageRoot>
                    <App />
                  </LanguageRoot>
                </WifiVaultProvider>
                <Toast.Provider placement="bottom end" />
              </TenantProvider>
            </AuthProvider>
          </BrowserRouter>
        </QueryClientProvider>
      </ErrorBoundary>
    </ThemeProvider>
  </React.StrictMode>
));
