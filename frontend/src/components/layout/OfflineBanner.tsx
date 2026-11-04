import { CloudOff } from "lucide-react";

import { useOfflineStatus } from "@/api/offlineCache";
import { shortAgo } from "@/lib/shortAgo";
import { useNow } from "@/lib/useNow";

/** Said while the pages show the copy saved on this device (#331), gone as
 *  soon as IPMaze answers again. Neutral, not an error: reading works. */
export function OfflineBanner() {
  const { offline, savedAt } = useOfflineStatus();
  const now = useNow();
  if (!offline) return null;
  const age = savedAt == null ? null : shortAgo(savedAt, now);
  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-2 border-b border-warning/30 bg-warning/10 px-4 py-2 text-sm text-default-700"
    >
      <CloudOff size={15} className="shrink-0 text-warning" aria-hidden />
      <span>
        IPMaze can't be reached: showing the copy saved on this device
        {age && <span className="font-mono">{age === "just now" ? " just now" : ` ${age} ago`}</span>}. Changes need a
        connection.
      </span>
    </div>
  );
}
