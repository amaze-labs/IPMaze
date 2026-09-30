import { useEffect, useState } from "react";

/** "Now", ticking every `stepMs`: relative ages ("2 min", "updated 3 h
 *  ago") move on their own instead of freezing at the last render. */
export function useNow(stepMs = 60_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), stepMs);
    return () => window.clearInterval(t);
  }, [stepMs]);
  return now;
}
