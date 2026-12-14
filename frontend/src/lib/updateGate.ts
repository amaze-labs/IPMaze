// When a new build may replace the page (#468). Applying an update reloads
// the tab, so it waits for a moment when nothing can be lost:
//
//   - never while a dialog is open — every editor in the app is a modal, so
//     an open one may hold a half-filled form, even in a tab left in the
//     background to copy a MAC address;
//   - otherwise when the tab is hidden, when nobody has touched it for
//     IDLE_MS (a wall display that never goes hidden still gets the new
//     build), or right after a load, before the first click or key press.
//
// The same gate holds the reload a tab gets when ANOTHER tab's update takes
// control (`onNeedReload`): without it, the visible tab reloaded under the
// user's hands.
const IDLE_MS = 2 * 60_000;
const FRESH_LOAD_MS = 30_000;
const RETRY_MS = 15_000;

const loadedAt = Date.now();
let lastInput = 0;
let pending: (() => void) | null = null;

const busy = () => document.querySelector('[role="dialog"], [role="alertdialog"]') !== null;

function tryRun(): void {
  if (!pending || busy()) return;
  const now = Date.now();
  const away = document.visibilityState === "hidden";
  const idle = now - Math.max(lastInput, loadedAt) >= IDLE_MS;
  const fresh = lastInput === 0 && now - loadedAt < FRESH_LOAD_MS;
  if (away || idle || fresh) {
    const run = pending;
    pending = null;
    run();
  }
}

for (const type of ["pointerdown", "keydown"]) {
  window.addEventListener(type, () => (lastInput = Date.now()), { capture: true, passive: true });
}
document.addEventListener("visibilitychange", tryRun);
setInterval(tryRun, RETRY_MS);

/** Run `action` (an update or a reload) as soon as nothing can be lost. */
export function whenSafeToReload(action: () => void): void {
  pending = action;
  tryRun();
}
