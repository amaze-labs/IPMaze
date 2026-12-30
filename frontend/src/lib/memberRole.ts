import { TENANT_ROLES, type TenantMember, type TenantRole } from "@/api/schemas";
import { locale } from "@/i18n";

/** What a member is shown and chosen as. The API keeps three roles: an owner
 *  is an admin with a mark (#738). */
export const MEMBER_ROLES = ["owner", ...TENANT_ROLES] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

export const memberRole = (m: { role: TenantRole; is_owner: boolean }): MemberRole =>
  m.is_owner ? "owner" : m.role;

export const memberName = (m: TenantMember): string => m.full_name || m.username;

/** "Alice, Bob and Carol", in the interface's language. */
export const nameList = (members: TenantMember[]): string =>
  new Intl.ListFormat(locale(), { type: "conjunction" }).format(members.map(memberName));
