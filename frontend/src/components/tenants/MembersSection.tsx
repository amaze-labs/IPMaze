import { useMemo, useRef, useState } from "react";
import { Spinner } from "@heroui/react";
import { Crown, Eye, Trash2, UserPlus, Users } from "lucide-react";
import { useTranslation } from "react-i18next";

import { TENANT_ROLES, type TenantMember } from "@/api/schemas";
import { ListSearch } from "@/components/common/ListSearch";
import { UserAvatar } from "@/components/common/UserAvatar";
import { AccessEndFact, accessFacts } from "@/components/tenants/AccessEnd";
import { SitesFact } from "@/components/tenants/SiteLimit";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem } from "@/components/ui/fields";
import { ModalSection } from "@/components/ui/Modal";
import { accessEnded } from "@/lib/accessEnd";
import { matchesSearch } from "@/lib/inventorySearch";
import { MEMBER_ROLES, memberName, memberRole, type MemberRole } from "@/lib/memberRole";
import { cn } from "@/lib/utils";

const ACCESS = {
  sites: (m: TenantMember) => !!m.sites,
  ends: (m: TenantMember) => !!m.access_ends_at,
  attention: (m: TenantMember) => m.sites?.site_ids.length === 0 || accessEnded(m.access_ends_at),
};
type AccessKind = keyof typeof ACCESS;
const ACCESS_KINDS = Object.keys(ACCESS) as AccessKind[];

const ALL = "__all__";

const ownersThenName = (a: TenantMember, b: TenantMember) =>
  Number(b.is_owner) - Number(a.is_owner) ||
  memberName(a).localeCompare(memberName(b), undefined, { numeric: true, sensitivity: "base" });

/** One filter of the toolbar: "all", or a choice somebody matches. */
function FilterSelect<T extends string>({
  label,
  all,
  value,
  options,
  onChange,
}: {
  label: string;
  all: string;
  value: T | null;
  options: { id: T; label: string; count: number }[];
  onChange: (value: T | null) => void;
}) {
  return (
    <SelectInput
      aria-label={label}
      size="sm"
      className="min-w-0 flex-1 md:w-48 md:flex-none"
      value={value ?? ALL}
      renderValue={() => options.find((o) => o.id === value)?.label ?? all}
      onChange={(k) => onChange(k == null || k === ALL ? null : (k as T))}
    >
      {[
        <SelectItem key={ALL} id={ALL} textValue={all} />,
        ...options.map((o) => (
          <SelectItem
            key={o.id}
            id={o.id}
            textValue={o.label}
            endContent={<span className="font-mono text-[11px] tabular-nums text-default-400">{o.count}</span>}
          />
        )),
      ]}
    </SelectInput>
  );
}

interface MembersSectionProps {
  members: TenantMember[];
  isLoading: boolean;
  isError: boolean;
  /** Who is looking, and what they are here. */
  userId?: string;
  isAdmin: boolean;
  isOwner: boolean;
  isRoleBusy: boolean;
  removingId?: string;
  onAdd: () => void;
  onAccess: (member: TenantMember) => void;
  onRole: (member: TenantMember, role: MemberRole) => void;
  onRemove: (member: TenantMember) => void;
}

/** Who is in a workspace: owners first, with a search and two filters over
 *  the list the API already gave. */
export function MembersSection({
  members,
  isLoading,
  isError,
  userId,
  isAdmin,
  isOwner,
  isRoleBusy,
  removingId,
  onAdd,
  onAccess,
  onRole,
  onRemove,
}: MembersSectionProps) {
  const { t } = useTranslation(["tenants", "common", "appliances", "labels", "layout"]);
  const [search, setSearch] = useState("");
  const [role, setRole] = useState<MemberRole | null>(null);
  const [access, setAccess] = useState<AccessKind | null>(null);
  const toolbar = useRef<HTMLDivElement>(null);

  const sorted = useMemo(() => [...members].sort(ownersThenName), [members]);
  const roles = MEMBER_ROLES.map((r) => ({
    id: r,
    label: t(`roles.${r}`),
    count: members.filter((m) => memberRole(m) === r).length,
  })).filter((o) => o.count > 0);
  const kinds = ACCESS_KINDS.map((k) => ({
    id: k,
    label: t(`settings.filter.${k}`),
    count: members.filter(ACCESS[k]).length,
  })).filter((o) => o.count > 0);

  // Whoever matched has changed or gone: back to everybody, for good, or the
  // filter would come back by itself with the next one who matches.
  if (role && !roles.some((o) => o.id === role)) setRole(null);
  if (access && !kinds.some((o) => o.id === access)) setAccess(null);
  const canFilter = members.length > 1;
  if (search && !canFilter) setSearch("");

  const shown = sorted.filter(
    (m) =>
      (!role || memberRole(m) === role) &&
      (!access || ACCESS[access](m)) &&
      matchesSearch(search, { texts: [m.full_name, `@${m.username}`, m.email], ips: [], macs: [] }),
  );
  const isFiltering = !!(search.trim() || role || access);

  return (
    <ModalSection
      icon={Users}
      title={
        <>
          {t("settings.members")}
          {members.length > 0 && (
            <span aria-live="polite" className="ml-2 text-default-400">
              {isFiltering ? t("labels:detail.togetherCount", { n: shown.length, total: members.length }) : members.length}
            </span>
          )}
        </>
      }
      right={
        isAdmin ? (
          <Button variant="primary" size="sm" className="font-medium" startContent={<UserPlus size={14} />} onPress={onAdd}>
            {t("settings.invite.title")}
          </Button>
        ) : undefined
      }
    >
      {canFilter && (
        <div ref={toolbar} tabIndex={-1} className="mt-1 flex flex-wrap items-center gap-2 outline-none">
          <ListSearch value={search} onChange={setSearch} placeholder={t("settings.filter.search")} />
          <FilterSelect label={t("common:fields.role")} all={t("settings.filter.allRoles")} value={role} options={roles} onChange={setRole} />
          {kinds.length > 0 && (
            <FilterSelect label={t("access.button")} all={t("settings.filter.anyAccess")} value={access} options={kinds} onChange={setAccess} />
          )}
        </div>
      )}
      {isLoading ? (
        <div className="flex items-center justify-center py-10">
          <Spinner color="accent" size="md" />
        </div>
      ) : isError ? (
        <p role="alert" className="text-xs text-danger">
          {t("settings.membersLoadError")}
        </p>
      ) : shown.length === 0 && isFiltering ? (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-default-500">
          {t("appliances:list.noMatchHint")}
          <Button
            size="sm"
            variant="outline"
            onPress={() => {
              setSearch("");
              setRole(null);
              setAccess(null);
              // This button goes away: the keyboard goes on from the search.
              toolbar.current?.focus();
            }}
          >
            {t("layout:noMatches.clear")}
          </Button>
        </p>
      ) : (
        <ul className="@container divide-y divide-foreground/[0.06]">
          {shown.map((m) => {
            const isMe = m.user_id === userId;
            // An owner is the owners' business.
            const canChange = isAdmin && (isOwner || !m.is_owner);
            const canEnd = canChange && m.role !== "admin";
            return (
              <li
                key={m.user_id}
                className={cn(
                  "flex items-center gap-3 py-3 last:pb-0",
                  // Three controls don't fit next to a name.
                  canEnd && "@max-lg:flex-wrap",
                )}
              >
                <UserAvatar avatarBase64={m.avatar_base64} gravatarUrl={m.gravatar_url} name={m.full_name ?? m.username} size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-medium">
                    {m.full_name ?? m.username}
                    {/* The role at the end of the row says it in words. */}
                    {m.is_owner && (
                      <span title={t("roles.owner")} className="ml-1.5 inline-block align-[-1px] text-default-400">
                        <Crown size={13} aria-hidden />
                      </span>
                    )}
                    {isMe && <span className="font-normal text-default-400"> {t("settings.you")}</span>}
                  </p>
                  <p className="break-all font-mono text-[11px] text-default-500">
                    @{m.username}
                    {m.email ? ` · ${m.email}` : ""}
                  </p>
                  {(m.sites || m.access_ends_at) && (
                    <p className={accessFacts}>
                      {m.sites && <SitesFact sites={m.sites} />}
                      {m.access_ends_at && <AccessEndFact at={m.access_ends_at} />}
                    </p>
                  )}
                </div>

                <div className={cn("flex shrink-0 items-center gap-2", canEnd && "@max-lg:basis-full @max-lg:pl-11")}>
                  {canEnd && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="shrink-0 font-medium"
                      startContent={<Eye size={14} />}
                      aria-label={t("access.for", { username: m.username })}
                      onPress={() => onAccess(m)}
                    >
                      {t("access.button")}
                    </Button>
                  )}
                  {canChange ? (
                    <SelectInput
                      aria-label={t("settings.roleFor", { username: m.username })}
                      size="sm"
                      className="w-32 shrink-0"
                      value={memberRole(m)}
                      isDisabled={isRoleBusy}
                      onChange={(k) => {
                        if (k) onRole(m, k as MemberRole);
                      }}
                    >
                      {(isOwner ? MEMBER_ROLES : TENANT_ROLES).map((r) => (
                        <SelectItem key={r} id={r} textValue={t(`roles.${r}`)} />
                      ))}
                    </SelectInput>
                  ) : (
                    <span className={cn("w-32 shrink-0 text-default-500", isAdmin ? "pl-3 text-sm" : "pr-1 text-right text-xs")}>
                      {t(`roles.${memberRole(m)}`)}
                    </span>
                  )}
                  {canChange && !isMe ? (
                    <Button
                      isIconOnly
                      size="sm"
                      variant="ghost"
                      className="shrink-0 !rounded-full text-danger"
                      isLoading={removingId === m.user_id}
                      onPress={() => onRemove(m)}
                      aria-label={t("settings.remove", { username: m.username })}
                    >
                      <Trash2 size={15} />
                    </Button>
                  ) : (
                    // The bin's place, so the roles stay in one column.
                    isAdmin && <span aria-hidden className="w-8 shrink-0 @max-lg:hidden" />
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </ModalSection>
  );
}
