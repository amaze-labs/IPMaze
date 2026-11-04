import { de, enUS, es, fr, it } from "date-fns/locale";

import { locale } from "@/i18n";

const LOCALES = { en: enUS, it, de, fr, es };

/** date-fns' locale for the active UI language (dates and "… ago"). */
export const dateFnsLocale = () => LOCALES[locale()];
