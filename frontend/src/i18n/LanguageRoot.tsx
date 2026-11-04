import { Fragment, type ReactNode } from "react";
import { I18nProvider } from "react-aria-components";
import { useTranslation } from "react-i18next";

/**
 * Re-mounts the app when the language changes (#330), so text computed
 * outside a `useTranslation` component — lib helpers, memoised rows, the
 * drawings — is rebuilt too. A language change is rare (Settings), so
 * losing the open modal is the honest price for never showing a half-
 * translated page. React Aria's own strings and date pickers follow the
 * same language through its provider.
 */
export function LanguageRoot({ children }: { children: ReactNode }) {
  const { i18n } = useTranslation();
  return (
    <I18nProvider locale={i18n.language}>
      <Fragment key={i18n.language}>{children}</Fragment>
    </I18nProvider>
  );
}
