import { formatDistance } from "date-fns";

import { locale } from "@/i18n";
import { dateFnsLocale } from "@/lib/dateLocale";

/** A calendar date in the user's language (`12 Nov 2026`), from an ISO timestamp. */
export function formatDate(iso: string): string {
  return new Intl.DateTimeFormat(locale(), { dateStyle: "medium" }).format(new Date(iso));
}

/** `5 minutes ago`, for a sentence with room (`shortAgo` is the compact one).
 *  Never in the future: the server's clock, or a `now` that ticks, may lag. */
export function timeAgo(iso: string, now: number): string {
  return formatDistance(Math.min(Date.parse(iso), now), now, { addSuffix: true, locale: dateFnsLocale() });
}
