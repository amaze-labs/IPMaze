import { Search } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

/**
 * Search-trigger pill displayed in the sidebar above the Inventory
 * list. Visually it looks like an input but it's actually a button —
 * clicking opens the global search palette. The `/` keybinding hint
 * inside the right edge tells users they can summon the palette
 * without ever clicking.
 */

interface SearchTriggerProps {
  onClick: () => void;
}

export function SearchTrigger({ onClick }: SearchTriggerProps) {
  const { t } = useTranslation("layout");
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={t("shell.openSearch")}
      className="group w-full flex items-center gap-2.5 h-9 px-3 mb-4 rounded-xl bg-foreground/[0.04] border border-foreground/[0.08] hover:bg-foreground/[0.06] hover:border-foreground/[0.15] transition-colors text-left"
    >
      <Search
        size={14}
        className="text-default-400 group-hover:text-default-500 transition-colors shrink-0"
      />
      <span className="flex-1 text-sm text-default-500 leading-none flex items-center gap-1.5">
        <Trans
          t={t}
          i18nKey="search.trigger"
          components={{
            kbd: (
              <kbd className="inline-flex items-center justify-center h-5 px-1.5 rounded-md bg-foreground/[0.08] border border-foreground/[0.12] text-[10px] font-mono text-default-500" />
            ),
          }}
        />
      </span>
    </button>
  );
}
