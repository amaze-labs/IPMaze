import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Chip, Dropdown, Header, Label, Separator, toast, type Key } from "@heroui/react";
import {
  Building2,
  Check,
  ChevronsUpDown,
  Home,
  Lock,
  Mail,
  Plus,
  Settings2,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import { useTenant } from "@/auth/TenantContext";
import { eyebrow } from "@/components/common/Section";
import { listMyInvitations } from "@/api/endpoints/invitations";
import { openPersonalWorkspace } from "@/api/endpoints/workspace";
import { InvitationsModal } from "@/components/layout/InvitationsModal";
import { cn } from "@/lib/utils";
import { memberRole } from "@/lib/memberRole";
import { ERROR_TOAST_MS } from "@/lib/mutationErrors";

/** The trigger's workspace tile: flat, hairline ring, no glow. */
const workspaceIcon =
  "flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary-600 ring-1 ring-inset ring-primary/25";

// Sentinel keys for the non-tenant rows. Real tenant ids are UUIDs, so
// these can never collide with a tenant.
const PERSONAL_KEY = "__personal__";
const CREATE_KEY = "__create__";
const CREATE_PERSONAL_KEY = "__create_personal__";
const MANAGE_KEY = "__manage__";
const INVITATIONS_KEY = "__invitations__";

interface TenantSwitcherProps {
  /** Fired when the "Create tenant" item is picked. */
  onCreate?: () => void;
  /** Fired with the active tenant's id when "Manage tenant" is picked, or
   *  "personal" for Personal's "Manage workspace" (#740). */
  onManage?: (workspaceId: string) => void;
  /** Fired after any selection — used to close the mobile drawer. */
  onSelect?: () => void;
}

export function TenantSwitcher({
  onCreate,
  onManage,
  onSelect,
}: TenantSwitcherProps) {
  const { t } = useTranslation(["layout", "common"]);
  const { tenants, activeTenantId, hasPersonal, setActiveTenant, enterWorkspace } =
    useTenant();
  const active = tenants.find((x) => x.id === activeTenantId) ?? null;
  const [invitationsOpen, setInvitationsOpen] = useState(false);
  const { data: invitations = [] } = useQuery({
    queryKey: ["invitations"],
    queryFn: listMyInvitations,
    refetchOnWindowFocus: true,
  });
  const pending = invitations.length;
  const manageLabel = active ? "tenantSwitcher.manage" : "tenantSwitcher.manageWorkspace";

  // Refused, it is a toast like any failed save, and the workspace stays.
  const createPersonal = useMutation({
    mutationFn: openPersonalWorkspace,
    onSuccess: async () => {
      await enterWorkspace(null);
      onSelect?.();
    },
  });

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
    if (k === CREATE_PERSONAL_KEY) {
      createPersonal.mutate();
      return;
    }
    if (k === MANAGE_KEY) {
      onManage?.(active?.id ?? "personal");
      onSelect?.();
      return;
    }
    // Locked by the workspace's two-factor policy (#414): say how to get in.
    if (tenants.find((x) => x.id === k)?.mfa_blocked) {
      toast.warning(t("tenantSwitcher.mfaLockedHint"), { timeout: ERROR_TOAST_MS });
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
            {active ? t(`roles.${memberRole(active)}`) : t("common:entities.workspace")}
          </span>
        </span>
        {pending > 0 ? (
          <span
            aria-label={t("tenantSwitcher.pendingBadge", { count: pending })}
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
                  textValue={t("tenantSwitcher.pendingItem", { count: pending })}
                >
                  <Mail size={16} className="text-primary" />
                  <Label className="font-normal text-primary">
                    {t("tenantSwitcher.pendingItem", { count: pending })}
                  </Label>
                </Dropdown.Item>
              </Dropdown.Section>
              <Separator />
            </>
          ) : null}

          <Dropdown.Section>
            <Header className={eyebrow}>{t("common:entities.workspace")}</Header>
            {/* A personal workspace is optional (#735). */}
            {hasPersonal && (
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
                <Label
                  className={cn(
                    "flex-1 min-w-0 truncate font-normal",
                    tenant.mfa_blocked && "text-default-400",
                  )}>
                  {tenant.name}
                </Label>
                <span className="flex items-center gap-1.5">
                  {tenant.mfa_blocked ? (
                    <Lock
                      size={14}
                      className="text-default-400"
                      aria-label={t("tenantSwitcher.mfaLocked")}
                    />
                  ) : null}
                  <Chip size="sm" color="accent" variant="soft" className="rounded-full">
                    {t(`roles.${memberRole(tenant)}`)}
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
            {/* The settings page of the workspace in use. */}
            {active || (hasPersonal && activeTenantId === null) ? (
              <Dropdown.Item id={MANAGE_KEY} textValue={t(manageLabel)}>
                <Settings2 size={16} className="text-default-500" />
                <Label className="font-normal">{t(manageLabel)}</Label>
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
            {!hasPersonal && (
              <Dropdown.Item
                id={CREATE_PERSONAL_KEY}
                textValue={t("tenantSwitcher.createPersonal")}
                className="text-primary data-[hovered=true]:text-primary"
              >
                <Plus size={16} className="text-primary" />
                <Label className="font-normal text-primary">{t("tenantSwitcher.createPersonal")}</Label>
              </Dropdown.Item>
            )}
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
