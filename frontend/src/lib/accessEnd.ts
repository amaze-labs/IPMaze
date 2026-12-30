import { endOfDay, format, isSameSecond } from "date-fns";

import { dateFnsLocale } from "@/lib/dateLocale";

/** The day something ends on; with the time when it isn't the end of that day
 *  here (a script set it, or somebody in another time zone). */
export function lastDay(at: string | Date): string {
  const date = new Date(at);
  return format(date, isSameSecond(date, endOfDay(date)) ? "PP" : "PPp", { locale: dateFnsLocale() });
}

/** An access to a workspace that has ended (#742). A member's never shows: the
 *  API leaves them out from that moment. An invitation's can. */
export const accessEnded = (at?: string | null): at is string => !!at && new Date(at) <= new Date();
