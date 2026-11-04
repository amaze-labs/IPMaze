import { locale } from "@/i18n";

/** A calendar date in the user's language (`12 Nov 2026`), from an ISO timestamp. */
export function formatDate(iso: string): string {
  return new Intl.DateTimeFormat(locale(), { dateStyle: "medium" }).format(new Date(iso));
}
