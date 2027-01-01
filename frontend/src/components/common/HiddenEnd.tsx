import { EyeOff } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";

/** The other end of something, at a site this access doesn't see (#742): said
 *  to be there, never what it is. `children`: what to call it. */
export function HiddenEnd({ children, className }: { children?: string; className?: string }) {
  const { t } = useTranslation("common");
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-default-500", className)}>
      <EyeOff size={13} className="shrink-0 text-default-400" aria-hidden />
      {children ?? t("cantSee")}
    </span>
  );
}
