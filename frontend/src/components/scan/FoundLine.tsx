import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type { FoundDevice } from "@/lib/scanFinds";

export const foundLink = "rounded-sm text-link outline-none hover:underline focus-visible:ring-2 focus-visible:ring-primary/50";

/** Above the fields of a form filled in from a find (#595): what the scan saw,
 *  and as `children` what else the device may be. */
export function FoundLine({ found, children }: { found: FoundDevice; children?: ReactNode }) {
  const { t } = useTranslation("scan");
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-2xl border border-foreground/[0.08] bg-content2/60 px-3.5 py-2.5 text-[13px]">
      <p className="min-w-0 break-words">
        {t("found.by")} <span className="font-mono">{found.seenAt}</span>
        {found.mac && <> · <span className="font-mono">{found.mac}</span></>}
        {found.maker && <> · {found.maker}</>}
        {found.inPool && <> · {t("found.inPool")}</>}
      </p>
      {children && <div className="flex flex-wrap gap-x-4 gap-y-1 sm:ml-auto">{children}</div>}
    </div>
  );
}
