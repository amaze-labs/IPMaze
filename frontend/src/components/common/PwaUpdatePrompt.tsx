import { useEffect, useState } from "react";
import { Download, X } from "lucide-react";

import { Button } from "@/components/ui/Button";

// Listens for the `ipmaze:pwa-update-available` event main.tsx fires
// when vite-plugin-pwa's `onNeedRefresh` fires (i.e. a newer SW is
// installed and waiting). Shows a top banner with a "Reload" button
// that triggers `updateSW(true)` via the global hook also wired in
// main.tsx. The user can dismiss the banner; the next reload picks up
// the new SW anyway.

export function PwaUpdatePrompt() {
  const [available, setAvailable] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    const onAvailable = () => setAvailable(true);
    window.addEventListener(
      "ipmaze:pwa-update-available",
      onAvailable,
    );
    return () =>
      window.removeEventListener(
        "ipmaze:pwa-update-available",
        onAvailable,
      );
  }, []);

  if (!available || dismissed) return null;

  return (
    <div className="fixed top-0 inset-x-0 z-[100001] bg-content2/95 backdrop-blur-md border-b border-primary/40 px-4 pt-safe-modal pb-2 flex items-center justify-between gap-3 shadow-lg">
      <div className="flex items-center gap-2 text-sm">
        <Download size={14} className="text-primary-400" />
        <span>A new version of IPMaze is available.</span>
      </div>
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="primary"
          className="!rounded-xl"
          onPress={() => window.__ipmazePwaUpdate?.()}
        >
          Reload
        </Button>
        <button
          type="button"
          aria-label="Dismiss"
          onClick={() => setDismissed(true)}
          className="w-7 h-7 rounded-full flex items-center justify-center text-default-500 hover:text-foreground hover:bg-foreground/[0.06] transition-colors"
        >
          <X size={14} />
        </button>
      </div>
    </div>
  );
}
