import { Chip, Dropdown, Header, Label, Separator, type Key } from "@heroui/react";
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

  const handleAction = (key: Key) => {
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
    <Dropdown>
      <Dropdown.Trigger className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl bg-foreground/[0.03] border border-foreground/[0.06] hover:bg-foreground/[0.05] transition-colors text-left outline-none focus-visible:ring-2 focus-visible:ring-primary/50">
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
      </Dropdown.Trigger>

      <Dropdown.Popover
        placement="bottom start"
        className="min-w-[15rem] border border-foreground/[0.08] bg-content1/95 backdrop-blur-xl"
      >
        <Dropdown.Menu aria-label="Switch workspace" onAction={handleAction}>
          <Dropdown.Section>
            <Header>Workspace</Header>
            <Dropdown.Item id={PERSONAL_KEY} textValue="Personal">
              <UserAvatar
                size="sm"
                avatarBase64={user?.avatar_base64}
                gravatarUrl={user?.gravatar_url}
                name={user?.full_name ?? user?.username}
              />
              <Label className="flex-1 font-normal">Personal</Label>
              {activeTenantId === null ? (
                <Check size={16} className="text-primary" />
              ) : null}
            </Dropdown.Item>
            {tenants.map((t) => (
              <Dropdown.Item key={t.id} id={t.id} textValue={t.name}>
                <Building2 size={16} className="text-default-500 shrink-0" />
                <Label className="flex-1 min-w-0 truncate font-normal">
                  {t.name}
                </Label>
                <span className="flex items-center gap-1.5">
                  <Chip size="sm" color="accent" variant="soft" className="rounded-full">
                    {ROLE_LABEL[t.role]}
                  </Chip>
                  {activeTenantId === t.id ? (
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
              <Dropdown.Item id={MANAGE_KEY} textValue="Manage tenant">
                <Settings2 size={16} className="text-default-500" />
                <Label className="font-normal">Manage tenant</Label>
              </Dropdown.Item>
            ) : null}
            <Dropdown.Item
              id={CREATE_KEY}
              textValue="Create tenant"
              className="text-primary data-[hovered=true]:text-primary"
            >
              <Plus size={16} className="text-primary" />
              <Label className="font-normal text-primary">Create tenant</Label>
            </Dropdown.Item>
          </Dropdown.Section>
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}
