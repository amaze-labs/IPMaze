import { locale } from "@/i18n";

/** "Acme Labs, Test Lab and Shared Lab", in the interface's language. */
export const formatList = (items: string[]): string =>
  new Intl.ListFormat(locale(), { type: "conjunction" }).format(items);
