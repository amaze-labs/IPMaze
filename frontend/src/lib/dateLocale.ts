import type { Locale } from "date-fns";
import { de, enUS, es, fr, it, ja, ptBR, ru, zhCN } from "date-fns/locale";

import { locale, type Language } from "@/i18n";

const LOCALES: Record<Language, Locale> = { en: enUS, it, de, fr, es, pt: ptBR, "zh-Hans": zhCN, ja, ru };

/** date-fns' locale for the active UI language (dates and "… ago"). */
export const dateFnsLocale = () => LOCALES[locale()];
