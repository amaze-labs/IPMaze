import {
  Dropdown,
  DropdownTrigger,
  DropdownMenu,
  DropdownItem,
  DropdownSection,
  Chip,
} from "@heroui/react";
import {
  Building2,
  Check,
  ChevronsUpDown,
  Plus,
  Settings2,
} from "lucide-react";
import { useNavigate } from "react-router-dom";

import { useTenant } from "@/auth/TenantContext";
import { useAuth } from "@/auth/AuthContext";
import { UserAvatar } from "@/components/common/UserAvatar";
import { TenantRole } from "@/api/schemas";

const ROLE_LABEL: Record<TenantRole, string> = {
  admin: "Admin",
  manager: "Manager",
  viewer: "Viewer",
};

// Sentinel keys for the non-tenant rows. Real tenant ids are UUIDs, so
// these can never collide with a tenant.
const PERSONAL_KEY = "__personal__";
const CREATE_KEY = "__create__";
const MANAGE_KEY = "__manage__";

interface TenantSwitcherProps {
  /** Fired when the "Create tenant" item is picked. */
  onCreate?: () => void;
  /** Fired after any selection — used to close the mobile drawer. */
  onSelect?: () => void;
}

export function TenantSwitcher({ onCreate, onSelect }: TenantSwitcherProps) {
  const { tenants, activeTenantId, setActiveTenant } = useTenant();
  const { user } = useAuth();
  const navigate = useNavigate();
  const active = tenants.find((t) => t.id === activeTenantId) ?? null;

  const handleAction = (key: React.Key) => {
    const k = String(key);
    if (k === CREATE_KEY) {
      onCreate?.();
      return;
    }
    if (k === MANAGE_KEY) {
      if (active) navigate(`/tenants/${active.id}/settings`);
      onSelect?.();
      return;
    }
    setActiveTenant(k === PERSONAL_KEY ? null : k);
    onSelect?.();
  };

  return (
    <Dropdown placement="bottom-start" className="min-w-[15rem]">
      <DropdownTrigger>
        <button
          type="button"
          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl bg-foreground/[0.03] border border-foreground/[0.06] hover:bg-foreground/[0.05] transition-colors text-left outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
        >
          {active ? (
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-primary text-white shrink-0 shadow-xs shadow-primary/40">
              <Building2 size={15} strokeWidth={2} />
            </span>
          ) : (
            <UserAvatar
              size="sm"
              avatarBase64={user?.avatar_base64}
              gravatarUrl={user?.gravatar_url}
              name={user?.full_name ?? user?.username}
            />
          )}
          <span className="flex-1 min-w-0">
            <span className="block text-sm font-medium truncate text-foreground tracking-tight">
              {active ? active.name : "Personal"}
            </span>
            <span className="block text-[10px] uppercase tracking-[0.16em] text-default-400">
              {active ? ROLE_LABEL[active.role] : "Workspace"}
            </span>
          </span>
          <ChevronsUpDown size={15} className="text-default-400 shrink-0" />
        </button>
      </DropdownTrigger>

      <DropdownMenu
        aria-label="Switch workspace"
        variant="flat"
        onAction={handleAction}
      >
        <DropdownSection showDivider title="Workspace">
          {[
            <DropdownItem
              key={PERSONAL_KEY}
              startContent={
                <UserAvatar
                  size="sm"
                  avatarBase64={user?.avatar_base64}
                  gravatarUrl={user?.gravatar_url}
                  name={user?.full_name ?? user?.username}
                />
              }
              endContent={
                activeTenantId === null ? (
                  <Check size={16} className="text-primary" />
                ) : null
              }
            >
              Personal
            </DropdownItem>,
            ...tenants.map((t) => (
              <DropdownItem
                key={t.id}
                startContent={
                  <Building2 size={16} className="text-default-500" />
                }
                endContent={
                  <span className="flex items-center gap-1.5">
                    <Chip size="sm" color="primary" variant="flat">
                      {ROLE_LABEL[t.role]}
                    </Chip>
                    {activeTenantId === t.id ? (
                      <Check size={16} className="text-primary" />
                    ) : null}
                  </span>
                }
              >
                <span className="truncate">{t.name}</span>
              </DropdownItem>
            )),
          ]}
        </DropdownSection>

        <DropdownSection>
          {[
            // "Manage tenant" only makes sense inside a tenant.
            active ? (
              <DropdownItem
                key={MANAGE_KEY}
                startContent={
                  <Settings2 size={16} className="text-default-500" />
                }
              >
                Manage tenant
              </DropdownItem>
            ) : null,
            <DropdownItem
              key={CREATE_KEY}
              startContent={<Plus size={16} className="text-primary" />}
              className="text-primary data-[hover=true]:text-primary"
            >
              Create tenant
            </DropdownItem>,
          ].filter(Boolean)}
        </DropdownSection>
      </DropdownMenu>
    </Dropdown>
  );
}
