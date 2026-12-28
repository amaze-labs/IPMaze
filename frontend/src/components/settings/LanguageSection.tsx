import { Languages } from "lucide-react";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { updateUser } from "@/api/endpoints/users";
import { useAuth } from "@/auth/AuthContext";
import { ModalSection } from "@/components/ui/Modal";
import { SelectInput, SelectItem } from "@/components/ui/fields";
import { LANGUAGE_NAMES, LANGUAGES } from "@/i18n";

const BROWSER = "browser";

/** The account's UI language (#330): saved on the account, so it follows the
 *  user to every device; "Browser" (null) uses the browser's language. */
export function LanguageSection() {
  const { t } = useTranslation("settings");
  const { user, refresh } = useAuth();
  const save = useMutation({
    mutationFn: async (language: string | null) => {
      if (!user) return;
      await updateUser(user.id, { language });
    },
    // The new user carries the language; AuthContext applies it.
    onSuccess: () => refresh(),
  });
  return (
    <ModalSection icon={Languages} title={t("language.title")}>
      <p className="-mt-2 text-xs leading-relaxed text-default-500">{t("language.hint")}</p>
      <SelectInput
        aria-label={t("language.title")}
        className="max-w-sm"
        size="sm"
        value={user?.language ?? BROWSER}
        isDisabled={save.isPending || !user}
        onChange={(k) => {
          if (k == null) return;
          const next = String(k) === BROWSER ? null : String(k);
          if (next !== (user?.language ?? null)) save.mutate(next);
        }}
      >
        <SelectItem id={BROWSER} textValue={t("language.browser")}>
          {t("language.browser")}
        </SelectItem>
        {LANGUAGES.map((lng) => (
          <SelectItem key={lng} id={lng} textValue={LANGUAGE_NAMES[lng]}>
            <span lang={lng}>{LANGUAGE_NAMES[lng]}</span>
          </SelectItem>
        ))}
      </SelectInput>
    </ModalSection>
  );
}
