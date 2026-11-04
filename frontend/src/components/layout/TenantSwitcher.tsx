import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Chip, Dropdown, Header, Label, Separator, type Key } from "@heroui/react";
import {
  Building2,
  Check,
  ChevronsUpDown,
  Home,
  Mail,
  Plus,
  Settings2,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import { useTenant } from "@/auth/TenantContext";
import { eyebrow } from "@/components/common/Section";
import { TenantRole } from "@/api/schemas";
import { listMyInvitations } from "@/api/endpoints/invitations";
import { InvitationsModal } from "@/components/layout/InvitationsModal";
import { cn } from "@/lib/utils";

/** The trigger's workspace tile: flat, hairline ring, no glow. */
const workspaceIcon =
  "flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary-600 ring-1 ring-inset ring-primary/25";

export const ROLE_LABEL: Record<TenantRole, string> = {
  admin: "Admin",
  manager: "Manager",
  viewer: "Viewer",
};

// Sentinel keys for the non-tenant rows. Real tenant ids are UUIDs, so
// these can never collide with a tenant.
const PERSONAL_KEY = "__personal__";
const CREATE_KEY = "__create__";
const MANAGE_KEY = "__manage__";
const INVITATIONS_KEY = "__invitations__";

interface TenantSwitcherProps {
  /** Fired when the "Create tenant" item is picked. */
  onCreate?: () => void;
  /** Fired with the active tenant's id when "Manage tenant" is picked. */
  onManage?: (tenantId: string) => void;
  /** Fired after any selection — used to close the mobile drawer. */
  onSelect?: () => void;
}

export function TenantSwitcher({
  onCreate,
  onManage,
  onSelect,
}: TenantSwitcherProps) {
  const { t } = useTranslation(["layout", "common"]);
  const { tenants, activeTenantId, personalHidden, setActiveTenant } =
    useTenant();
  const active = tenants.find((x) => x.id === activeTenantId) ?? null;
  const [invitationsOpen, setInvitationsOpen] = useState(false);
  const { data: invitations = [] } = useQuery({
    queryKey: ["invitations"],
    queryFn: listMyInvitations,
    refetchOnWindowFocus: true,
  });
  const pending = invitations.length;

  const handleAction = (key: Key) => {
    const k = String(key);
    if (k === INVITATIONS_KEY) {
      // The drawer stays open behind the modal; it closes with it.
      setInvitationsOpen(true);
      return;
    }
    if (k === CREATE_KEY) {
      onCreate?.();
      return;
    }
    if (k === MANAGE_KEY) {
      if (active) onManage?.(active.id);
      onSelect?.();
      return;
    }
    setActiveTenant(k === PERSONAL_KEY ? null : k);
    onSelect?.();
  };

  return (
    <>
    <Dropdown>
      <Dropdown.Trigger className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl bg-foreground/[0.03] border border-foreground/[0.06] hover:bg-foreground/[0.05] transition-colors text-left outline-none focus-visible:ring-2 focus-visible:ring-primary/50">
        {/* A flat tile with a hairline ring: a building for a tenant, a
            home for Personal — never the user's avatar, which the footer
            card already shows. */}
        <span className={workspaceIcon}>
          {active ? (
            <Building2 size={15} strokeWidth={1.75} />
          ) : (
            <Home size={15} strokeWidth={1.75} />
          )}
        </span>
        <span className="flex-1 min-w-0">
          <span className="block text-sm font-medium truncate text-foreground tracking-tight">
            {active ? active.name : t("common:entities.personal")}
          </span>
          <span className={cn(eyebrow, "block")}>
            {active ? t(`roles.${active.role}`) : t("common:entities.workspace")}
          </span>
        </span>
        {pending > 0 ? (
          <span
            aria-label={`${pending} pending invitations`}
            className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-semibold text-primary-foreground"
          >
            {pending}
          </span>
        ) : null}
        <ChevronsUpDown size={15} className="text-default-400 shrink-0" />
      </Dropdown.Trigger>

      <Dropdown.Popover
        placement="bottom start"
        className="min-w-[15rem] border border-foreground/[0.08] bg-content1/95 backdrop-blur-xl"
      >
        <Dropdown.Menu aria-label={t("tenantSwitcher.switch")} onAction={handleAction}>
          {pending > 0 ? (
            <>
              <Dropdown.Section>
                <Dropdown.Item
                  id={INVITATIONS_KEY}
                  textValue={`Pending invitations · ${pending}`}
                >
                  <Mail size={16} className="text-primary" />
                  <Label className="font-normal text-primary">
                    Pending invitations · {pending}
                  </Label>
                </Dropdown.Item>
              </Dropdown.Section>
              <Separator />
            </>
          ) : null}

          <Dropdown.Section>
            <Header className={eyebrow}>{t("common:entities.workspace")}</Header>
            {/* Hidden by the user's preference (#294), never while they
                belong to no tenant. */}
            {personalHidden ? null : (
              <Dropdown.Item id={PERSONAL_KEY} textValue={t("common:entities.personal")}>
                <Home size={16} className="text-default-500 shrink-0" />
                <Label className="flex-1 font-normal">{t("common:entities.personal")}</Label>
                {activeTenantId === null ? (
                  <Check size={16} className="text-primary" />
                ) : null}
              </Dropdown.Item>
            )}
            {tenants.map((tenant) => (
              <Dropdown.Item key={tenant.id} id={tenant.id} textValue={tenant.name}>
                <Building2 size={16} className="text-default-500 shrink-0" />
                <Label className="flex-1 min-w-0 truncate font-normal">
                  {tenant.name}
                </Label>
                <span className="flex items-center gap-1.5">
                  <Chip size="sm" color="accent" variant="soft" className="rounded-full">
                    {t(`roles.${tenant.role}`)}
                  </Chip>
                  {activeTenantId === tenant.id ? (
                    <Check size={16} className="text-primary" />
                  ) : null}
                </span>
              </Dropdown.Item>
            ))}
          </Dropdown.Section>

          <Separator />

          <Dropdown.Section>
            {/* "Manage tenant" only makes sense inside a tenant. */}
            {active ? (
              <Dropdown.Item id={MANAGE_KEY} textValue={t("tenantSwitcher.manage")}>
                <Settings2 size={16} className="text-default-500" />
                <Label className="font-normal">{t("tenantSwitcher.manage")}</Label>
              </Dropdown.Item>
            ) : null}
            <Dropdown.Item
              id={CREATE_KEY}
              textValue={t("tenantSwitcher.create")}
              className="text-primary data-[hovered=true]:text-primary"
            >
              <Plus size={16} className="text-primary" />
              <Label className="font-normal text-primary">{t("tenantSwitcher.create")}</Label>
            </Dropdown.Item>
          </Dropdown.Section>
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
    <InvitationsModal
      isOpen={invitationsOpen}
      onClose={() => {
        setInvitationsOpen(false);
        onSelect?.();
      }}
    />
    </>
  );
}
