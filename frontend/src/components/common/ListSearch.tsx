import { Search } from "lucide-react";
import { useTranslation } from "react-i18next";

import { TextInput } from "@/components/ui/fields";
import { cn } from "@/lib/utils";

/** The search field of a list: a filter like its pills, matched by
 *  `matchesSearch`. It takes no key of its own: "/" is the global search. */
export function ListSearch({
  value,
  onChange,
  placeholder,
  className,
}: {
  value: string;
  onChange: (v: string) => void;
  /** What it looks at, where that isn't an inventory's name, IP, MAC, site. */
  placeholder?: string;
  className?: string;
}) {
  const { t } = useTranslation("common");
  return (
    <TextInput
      aria-label={t("listSearch.label")}
      placeholder={placeholder ?? t("listSearch.placeholder")}
      size="sm"
      value={value}
      onValueChange={onChange}
      onKeyDown={(e) => e.key === "Escape" && onChange("")}
      isClearable
      onClear={() => onChange("")}
      startContent={<Search size={13} className="text-default-400" aria-hidden />}
      className={cn("w-full md:w-60 md:shrink-0", className)}
    />
  );
}
