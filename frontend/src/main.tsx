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
import { WifiVaultProvider } from "./auth/WifiVaultContext";
import { ThemeProvider } from "./theme/ThemeContext";
import { ErrorBoundary } from "./components/common/ErrorBoundary";
import { mutationCache } from "./lib/mutationErrors";
import { initI18n } from "./i18n";
import { LanguageRoot } from "./i18n/LanguageRoot";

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
//
// Two gaps closed by #298. The browser looks for a new worker only on a full
// load (or its own ~24 h check), and the SPA never reloads, so an open tab
// would never see a new image: we ask every 5 minutes and when the tab comes
// back. And a refresh right after a pull draws the OLD shell from the
// precache and only then finds the new worker: one found before the first
// click or key press (and within 30 s of the load) is applied at once —
// nothing can be lost yet.
const UPDATE_CHECK_MS = 5 * 60_000;
const FRESH_LOAD_MS = 30_000;
const loadedAt = Date.now();
let interacted = false;
for (const type of ["pointerdown", "keydown"]) {
  window.addEventListener(type, () => (interacted = true), {
    capture: true,
    once: true,
  });
}
let updatePending = false;

const updateSW = registerSW({
  immediate: true,
  onNeedRefresh() {
    const fresh = !interacted && Date.now() - loadedAt < FRESH_LOAD_MS;
    if (document.visibilityState === "hidden" || fresh) {
      updateSW(true);
      return;
    }
    if (updatePending) return;
    updatePending = true;
    const onVisibilityChange = () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      updateSW(true);
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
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
