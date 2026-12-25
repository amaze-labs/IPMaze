import { Link } from "react-router-dom";
import { Unlink } from "lucide-react";
import { useTranslation } from "react-i18next";

import { chipClass } from "@/components/common/Chip";
import { cn } from "@/lib/utils";
import { recordPath, type PageLink } from "@/lib/pageLinks";
import type { PageRecords } from "./useRecords";

const shape = "h-[22px] max-w-full px-2 align-middle text-[12px]";

/** A link to a record in a page: the record's name of today, in its colour.
 *  Once it is deleted, the name written in the text, struck out. */
export function RecordChip({
  link,
  written,
  records,
  isLink = true,
}: {
  link: PageLink;
  /** Its name when it was linked. */
  written: string;
  records: PageRecords;
  /** False in the editor: a click there is for the cursor. */
  isLink?: boolean;
}) {
  const { t } = useTranslation("pages");
  if (records.isGone(link)) {
    return (
      <span title={t("link.deletedHint")} className={chipClass({ dashed: true, tone: "muted", className: shape })}>
        <Unlink size={11} className="shrink-0" aria-hidden />
        <span className="min-w-0 truncate font-mono line-through">{written}</span> {t("link.deleted")}
      </span>
    );
  }
  const r = records.get(link);
  const Icon = r?.icon;
  const colour = r && typeof r.tone === "object" ? { borderColor: r.tone.borderColor, color: r.tone.color } : undefined;
  const className = cn(
    chipClass({ mono: r?.mono, tone: r && typeof r.tone === "string" ? r.tone : "neutral", className: shape }),
    !r?.mono && "font-sans",
    (!r || r.tone === "neutral") && "bg-foreground/[0.03] text-foreground",
    isLink && "transition-colors hover:border-foreground/30 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60",
  );
  const body = (
    <>
      {Icon && <Icon size={12} className="shrink-0 opacity-70" aria-hidden />}
      <span className="min-w-0 truncate">{r?.name ?? written}</span>
      {r?.extra && <span className="text-default-400">{r.extra}</span>}
    </>
  );
  return isLink ? (
    <Link to={recordPath(link)} className={className} style={colour}>
      {body}
    </Link>
  ) : (
    <span className={className} style={colour}>
      {body}
    </span>
  );
}
