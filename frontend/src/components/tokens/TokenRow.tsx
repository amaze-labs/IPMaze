import { useId, useState, type ReactNode } from "react";
import { differenceInCalendarDays, format, isToday, isYesterday } from "date-fns";
import {
  Boxes, Building2, Calendar, ChevronDown, Clock, History, Home, Pencil, SlidersHorizontal, Trash2, type LucideIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import type { TokenLimits, TokenWorkspaces } from "@/api/schemas";
import { useTenant } from "@/auth/TenantContext";
import { Chip } from "@/components/common/Chip";
import { BriefLimits } from "@/components/tokens/summary";
import { TokenAddresses, type AddressesQuery } from "@/components/tokens/TokenAddresses";
import { useTokenLimits } from "@/components/tokens/useTokenLimits";
import { Button } from "@/components/ui/Button";
import { dateFnsLocale } from "@/lib/dateLocale";
import { forReader } from "@/lib/tokenLimits";
import { cn } from "@/lib/utils";

/** From here on the expiry is in the warning colour. */
const SOON_DAYS = 14;

const day = (at: string) => format(new Date(at), "PP", { locale: dateFnsLocale() });

/** What the two kinds of token have in common. */
export interface ListedToken {
  name: string;
  limits?: TokenLimits | null;
  created_at: string;
  last_used_at: string | null;
  expires_at?: string | null;
}

export const isExpired = (token: { expires_at?: string | null }) =>
  !!token.expires_at && new Date(token.expires_at) <= new Date();

/** A token in its list, personal or of a service (#741): what it is, where it
 *  works, until when, and when and from where it was used. An expired one can
 *  only be deleted. */
export function TokenRow({
  token,
  hint,
  readOnly,
  workspaces,
  addresses,
  deleteLabel,
  onEdit,
  onDelete,
  className,
}: {
  token: ListedToken;
  /** `ipmz_…BxSI` */
  hint: string;
  readOnly: boolean;
  /** Where a personal one works, null = everywhere; a service token's place
   *  is the list it is in. */
  workspaces?: TokenWorkspaces | null;
  addresses: AddressesQuery;
  deleteLabel: string;
  onEdit: () => void;
  onDelete: () => void;
  className?: string;
}) {
  const { t } = useTranslation(["tokenLimits", "common"]);
  const { data: catalogue } = useTokenLimits();
  const [open, setOpen] = useState(false);
  const panel = useId();
  const expired = isExpired(token);
  const used = token.last_used_at;

  return (
    <li className={className}>
      <div className="flex items-center gap-2 max-sm:items-start">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
            <p className={cn("min-w-0 break-all text-sm font-medium", expired && "opacity-55")}>{token.name}</p>
            <span className={cn("font-mono text-[11px] text-default-500", expired && "opacity-55")}>{hint}</span>
            {expired ? (
              <Chip className="border-0 bg-danger/15 font-medium text-danger">{t("list.expired")}</Chip>
            ) : (
              <Chip className={cn("border-0 font-medium", readOnly ? "bg-foreground/[0.08] text-default-600" : "bg-primary/15 text-link")}>
                {t(readOnly ? "access.read" : "access.write")}
              </Chip>
            )}
          </div>
          <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-default-600 max-sm:flex-col">
            {workspaces !== undefined && <Where workspaces={workspaces} />}
            {token.limits && catalogue && (
              <Fact icon={SlidersHorizontal}>
                <BriefLimits catalogue={readOnly ? forReader(catalogue) : catalogue} choice={token.limits} />
              </Fact>
            )}
            <Expires at={token.expires_at} />
            <button
              type="button"
              aria-expanded={open}
              aria-controls={panel}
              title={t("usage.whereFrom", { name: token.name })}
              onClick={() => setOpen(!open)}
              className="inline-flex items-center gap-1.5 self-start rounded-md text-left transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60"
            >
              <History size={13} aria-hidden className="shrink-0 text-default-500" />
              {used === null
                ? t("usage.never")
                : isToday(new Date(used))
                  ? t("list.usedToday")
                  : isYesterday(new Date(used))
                    ? t("list.usedYesterday")
                    : t("list.usedOn", { date: day(used) })}
              <ChevronDown size={12} aria-hidden className={cn("shrink-0 text-default-500 transition-transform", !open && "-rotate-90")} />
            </button>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {!expired && (
            <Button
              size="sm"
              variant="outline"
              className="min-w-0 gap-1.5 px-2.5 font-medium"
              aria-label={t("list.edit", { name: token.name })}
              onPress={onEdit}
            >
              <Pencil size={13} className="shrink-0" />
              <span className="hidden sm:inline">{t("common:actions.edit")}</span>
            </Button>
          )}
          <Button isIconOnly size="sm" variant="ghost" className="text-danger" aria-label={deleteLabel} onPress={onDelete}>
            <Trash2 size={14} />
          </Button>
        </div>
      </div>
      {open && (
        <div id={panel} className="mt-2.5 text-[11px] text-default-500">
          <p>{t("usage.created", { date: day(token.created_at) })}</p>
          {used !== null && <TokenAddresses query={addresses} />}
        </div>
      )}
    </li>
  );
}

function Fact({ icon: Icon, tone, children }: { icon: LucideIcon; tone?: "warning" | "danger"; children: ReactNode }) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5", tone === "warning" && "text-warning", tone === "danger" && "text-danger")}>
      <Icon size={13} aria-hidden className={cn("shrink-0", !tone && "text-default-500")} />
      <span className="min-w-0 break-words">{children}</span>
    </span>
  );
}

function Expires({ at }: { at?: string | null }) {
  const { t } = useTranslation("tokenLimits");
  if (!at) return <Fact icon={Calendar}>{t("list.neverExpires")}</Fact>;
  const date = new Date(at);
  if (date <= new Date()) return <Fact icon={Calendar} tone="danger">{t("list.expiredOn", { date: day(at) })}</Fact>;
  const days = differenceInCalendarDays(date, new Date());
  if (days > SOON_DAYS) return <Fact icon={Calendar}>{t("list.expiresOn", { date: day(at) })}</Fact>;
  return (
    <Fact icon={Clock} tone="warning">
      {days === 0 ? t("list.expiresToday") : t("list.expiresIn", { count: days })}
    </Fact>
  );
}

/** The workspaces a personal token is kept to, by name. */
function Where({ workspaces }: { workspaces: TokenWorkspaces | null }) {
  const { t } = useTranslation(["tokenLimits", "common"]);
  const { tenants } = useTenant();
  if (workspaces === null) return <Fact icon={Boxes}>{t("list.everyWorkspace")}</Fact>;
  const places = [
    ...(workspaces.personal ? [{ key: "personal", icon: Home, name: t("common:entities.personal") }] : []),
    ...tenants
      .filter((w) => workspaces.tenant_ids.includes(w.id))
      .map((w) => ({ key: w.id, icon: Building2, name: w.name })),
  ];
  if (!workspaces.personal && workspaces.tenant_ids.length === 0) {
    return <Fact icon={Boxes} tone="warning">{t("list.nowhere")}</Fact>;
  }
  if (places.length === 1) return <Fact icon={places[0].icon}>{t("worksIn.onlyOne", { name: places[0].name })}</Fact>;
  return (
    <span className="flex min-w-0 flex-wrap gap-x-4 gap-y-1.5">
      {places.map((p) => <Fact key={p.key} icon={p.icon}>{p.name}</Fact>)}
    </span>
  );
}
