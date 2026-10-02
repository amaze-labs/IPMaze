/**
 * The sites list's toolbar (spec §3.2): search (name, description, ISP,
 * public IP — an address finds the site it belongs to and answers in a
 * strip) and the Name / Utilization / Last speedtest sort. Speedtest data
 * comes only from the agent, so "Last speedtest" is offered, and the
 * placeholder mentions ISP, only when some site has one (#190). Stateless:
 * the page owns every value.
 */
import { useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { Link } from "react-router-dom";
import { Search } from "lucide-react";

import { Segmented } from "@/components/common/Segmented";
import { TextInput } from "@/components/ui/fields";
import type { SiteIpHit } from "@/lib/siteSearch";
import { cn } from "@/lib/utils";
import { siteLabel } from "@/lib/siteEmoji";
import { eyebrow } from "@/components/common/Section";

export const SITE_SORTS = ["name", "utilization", "seen"] as const;
export type SiteSort = (typeof SITE_SORTS)[number];

const SORT_OPTIONS: { id: SiteSort; label: string }[] = [
  { id: "name", label: "Name" },
  { id: "utilization", label: "Utilization" },
  { id: "seen", label: "Last speedtest" },
];
const SORT_OPTIONS_NO_SPEEDTEST = SORT_OPTIONS.filter((o) => o.id !== "seen");

/** What the answer strip says about an address query. */
export type SiteAnswer =
  | { state: "pending"; query: string }
  | { state: "hit"; query: string; hit: SiteIpHit; networksUnchecked?: boolean }
  | { state: "miss"; query: string; networksUnchecked?: boolean };

export interface SitesToolbarProps {
  search: string;
  onSearch: (q: string) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  sort: SiteSort;
  onSort: (s: SiteSort) => void;
  answer: SiteAnswer | null;
  /** Some site has a speedtest: offers the "Last speedtest" sort. */
  withSpeedtest: boolean;
  /** Some site's speedtest names its ISP: the placeholder mentions it. */
  withIsp: boolean;
}

const mono = "font-mono font-medium tabular-nums text-foreground";

/** Tailwind's `sm:`: below it the long placeholder is cut mid-sentence. */
const PHONE = "(max-width: 639.98px)";
const subscribePhone = (cb: () => void) => {
  const m = window.matchMedia?.(PHONE);
  m?.addEventListener("change", cb);
  return () => m?.removeEventListener("change", cb);
};
const isPhone = () => window.matchMedia?.(PHONE).matches === true;
const link = "font-medium text-link hover:underline focus-visible:outline-none focus-visible:underline";

function AnswerText({ answer }: { answer: SiteAnswer }) {
  const q = <span className={mono}>{answer.query}</span>;
  if (answer.state === "pending") return <>Looking up {q}…</>;
  // `["networks"]` failed: only the public addresses were checked.
  const unchecked = answer.networksUnchecked
    ? <> Networks couldn&apos;t be checked (they failed to load).</>
    : null;
  if (answer.state === "miss") {
    return unchecked ? (
      <>{q} is not in any site&apos;s public addresses.{unchecked}</>
    ) : (
      <>{q} is not in any site&apos;s networks or public addresses.</>
    );
  }
  return <><HitText q={q} hit={answer.hit} />{unchecked}</>;
}

function HitText({ q, hit }: { q: ReactNode; hit: SiteIpHit }) {
  const site = (
    <Link to={`/sites/${hit.site.id}`} className={link}>
      {siteLabel(hit.site)}
    </Link>
  );
  if (hit.network) {
    return (
      <>
        {q} is in{" "}
        <Link to={`/networks/${hit.network.id}`} className={cn(link, "font-mono tabular-nums")}>
          {hit.network.subnet}
        </Link>
        {hit.network.description ? ` ${hit.network.description}` : ""} at {site}.
      </>
    );
  }
  if (hit.public.source === "subscribed") {
    return (
      <>
        {q} is in <span className={mono}>{hit.public.value}</span>, the subscribed public subnet of {site}.
      </>
    );
  }
  return <>{q} is the reported public address of {site}.</>;
}

export function SitesToolbar(p: SitesToolbarProps) {
  const q = p.search;
  const addressy = /^[\d.:a-fA-F]+$/.test(q.trim()) && /\d/.test(q);
  const phone = useSyncExternalStore(subscribePhone, isPhone, () => false);
  return (
    <div className="mb-4 flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <TextInput
          ref={p.searchRef}
          aria-label="Search sites or look up an IP address"
          placeholder={
            phone
              ? "Search sites or any IP"
              : `Search name, ${p.withIsp ? "ISP, " : ""}public IP — or type any IP to find its site`
          }
          value={q}
          onValueChange={p.onSearch}
          isClearable
          startContent={<Search size={16} />}
          endContent={
            q ? undefined : (
              <kbd className="hidden rounded-small border border-foreground/[0.1] px-1.5 font-mono text-[11px] text-default-400 md:inline">/</kbd>
            )
          }
          inputClassName={addressy ? "font-mono text-[13px] tabular-nums" : undefined}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          className="w-full min-w-0 md:w-auto md:min-w-[260px] md:flex-1"
        />
        <div className="flex items-center gap-2 max-md:w-full max-md:justify-between">
          <span className={`shrink-0 ${eyebrow}`}>Sort</span>
          <Segmented
            label="Sort sites"
            value={p.sort}
            onChange={p.onSort}
            options={p.withSpeedtest ? SORT_OPTIONS : SORT_OPTIONS_NO_SPEEDTEST}
          />
        </div>
      </div>

      {p.answer && (
        <p
          role="status"
          aria-live="polite"
          className={cn(
            "flex items-start gap-2.5 rounded-large border px-3.5 py-2.5 text-xs leading-relaxed text-default-500",
            p.answer.state === "miss"
              ? "border-danger/35 bg-danger/[0.06]"
              : "border-primary/35 bg-primary/[0.07]"
          )}
        >
          <span
            aria-hidden
            className={cn(
              "mt-[5px] h-2 w-2 shrink-0 rounded-full",
              p.answer.state === "miss" ? "bg-danger" : p.answer.state === "pending" ? "bg-default-400" : "bg-success"
            )}
          />
          <span className="min-w-0">
            <AnswerText answer={p.answer} />
          </span>
        </p>
      )}
    </div>
  );
}
