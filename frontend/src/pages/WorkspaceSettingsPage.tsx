import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Spinner, toast } from "@heroui/react";
import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Building2,
  Calendar,
  Download,
  Eye,
  History,
  Key,
  KeyRound,
  LogOut,
  Trash2,
  TriangleAlert,
  UserMinus,
  UserPlus,
  Users,
  ShieldCheck,
  Mail,
  User,
} from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import {
  TenantUpdate,
  TenantUpdateSchema,
  InvitationCreate,
  TenantMember,
  TenantRole,
  TENANT_ROLES,
} from "@/api/schemas";
import {
  getTenant,
  setTenantMfaPolicy,
  updateTenant,
  addTenantOwner,
  removeTenantOwner,
  listTenantMembers,
  createTenantInvitation,
  listTenantInvitations,
  cancelTenantInvitation,
  updateTenantMemberRole,
  removeTenantMember,
} from "@/api/endpoints/tenants";
import { convertTenantToPersonal } from "@/api/endpoints/workspace";
import { ApiError, formatApiError } from "@/api/client";
import { useAuth } from "@/auth/AuthContext";
import { useTenant } from "@/auth/TenantContext";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { UserAvatar } from "@/components/common/UserAvatar";
import { Chip } from "@/components/common/Chip";
import { Fact } from "@/components/common/Fact";
import { NotFound } from "@/components/common/NotFound";
import { AccessDialog, AccessEndFact } from "@/components/tenants/AccessEnd";
import { SitesFact } from "@/components/tenants/SiteLimit";
import { DeleteTenantDialog } from "@/components/tenants/DeleteTenantDialog";
import { InviteDialog } from "@/components/tenants/InviteDialog";
import { LastOwnerDialog } from "@/components/tenants/LastOwnerDialog";
import { TenantTokensSection } from "@/components/tenants/TenantTokensSection";
import { AuditLog } from "@/components/tenants/AuditLog";
import { BackupSection } from "@/components/workspace/BackupSection";
import { WorkspacePanel, WorkspaceTabs } from "@/components/workspace/SettingsTabs";
import { Button } from "@/components/ui/Button";
import {
  SelectInput,
  SelectItem,
  TextAreaInput,
  TextInput,
  ToggleSwitch,
  fieldLabel,
  fieldLabelSuffix,
} from "@/components/ui/fields";
import { accessEnded, lastDay } from "@/lib/accessEnd";
import { formatDate } from "@/lib/formatDate";
import { formatList } from "@/lib/formatList";
import { MEMBER_ROLES, memberName, memberRole, type MemberRole } from "@/lib/memberRole";
import { WifiVaultSection } from "@/components/wifis/WifiVaultSection";
import { ModalSection, OnPageContext } from "@/components/ui/Modal";
import { usePageTitle } from "@/lib/pageTitle";
import { cn } from "@/lib/utils";

// Tokens, Backup, Wi-Fi passwords and Audit log are admin-only (the API
// refuses the rest), but for the export of a workspace about to be deleted.
const TABS = [
  { id: "general", icon: Building2 },
  { id: "members", icon: Users },
  { id: "tokens", icon: Key },
  { id: "backup", icon: Download },
  { id: "wifi", icon: KeyRound },
  { id: "audit", icon: History },
  { id: "danger", icon: TriangleAlert },
] as const;
// What a member's or an invitation's access is, under their name.
const facts = "mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-default-500";
const ADMIN_ONLY = new Set<string>(["tokens", "backup", "wifi", "audit"]);

/**
 * `/workspaces/:tenantId` (#510): a shared workspace's settings, opened from
 * the workspace switcher's "Manage tenant". A page, not the modal it was
 * (#290): the tabs sit on top (Danger apart at the right), the open one in
 * `?tab=`, and every section gets the room the modal lacked — the audit log
 * is the whole log, filters and pages included. No sidebar item matches the
 * route, so none is selected here.
 */
export function WorkspaceSettingsPage() {
  const { t } = useTranslation(["tenants", "common", "layout", "errors"]);
  const roleLabel = (r: MemberRole) => t(`roles.${r}`);
  const { tenantId = "" } = useParams();
  const id = tenantId;
  const isOpen = id !== "";
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user, refresh } = useAuth();
  const { tenants, activeTenantId, refreshTenants, setActiveTenant } = useTenant();

  // My role comes from the membership list TenantContext already holds — no
  // extra request. If it's not there, I'm not a member.
  const mine = useMemo(() => tenants.find((t) => t.id === tenantId), [tenants, tenantId]);
  const myRole = mine ? memberRole(mine) : null;
  // An owner is an admin who can also delete the workspace (#738).
  const isOwner = myRole === "owner";
  const isAdmin = isOwner || myRole === "admin";
  // About to be deleted (#681): every member can save a copy.
  const canExport = isAdmin || (!!mine?.delete_after && !mine.sites);

  const [params, setParams] = useSearchParams();
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmConvert, setConfirmConvert] = useState(false);
  const [removingUserId, setRemovingUserId] = useState<string | null>(null);
  // Who is about to become an owner: kept while its dialog closes.
  const [newOwner, setNewOwner] = useState<TenantMember | null>(null);
  // Kept while the window closes.
  const [accessOf, setAccessOf] = useState<TenantMember | null>(null);
  const [accessOpen, setAccessOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [confirmOwner, setConfirmOwner] = useState(false);
  // What the only owner asked for; the same.
  const [lastOwnerWants, setLastOwnerWants] = useState<"leave" | TenantRole>("leave");
  const [askLastOwner, setAskLastOwner] = useState(false);

  // The page and the sidebar show one workspace: opening the page (a reload,
  // a link) makes its workspace the active one, and switching workspace from
  // the switcher while here opens that one's page. A workspace left, deleted
  // or lost has none: the Home.
  const isMember = tenants.some((x) => x.id === id);
  const adopted = useRef(false);
  useEffect(() => {
    if (isMember && activeTenantId !== id && !adopted.current) {
      adopted.current = true;
      setActiveTenant(id);
    }
  }, [isMember, id, activeTenantId, setActiveTenant]);
  const lastScope = useRef(activeTenantId);
  useEffect(() => {
    if (lastScope.current === activeTenantId) return;
    lastScope.current = activeTenantId;
    // Our own adoption above lands on this page's workspace: not a switch.
    if (activeTenantId === id) return;
    const personal = isMember ? "/workspaces/personal" : "/";
    navigate(activeTenantId ? `/workspaces/${activeTenantId}` : personal, { replace: true });
  }, [activeTenantId, id, isMember, navigate]);

  const tenantQuery = useQuery({
    queryKey: ["tenant", id],
    queryFn: () => getTenant(id),
    enabled: isOpen,
  });

  const membersQuery = useQuery({
    queryKey: ["tenant", id, "members"],
    queryFn: () => listTenantMembers(id),
    enabled: isOpen,
  });

  const invitationsQuery = useQuery({
    queryKey: ["tenant", id, "invitations"],
    queryFn: () => listTenantInvitations(id),
    enabled: isOpen && isAdmin,
  });
  const invitations = invitationsQuery.data ?? [];

  const members = membersQuery.data ?? [];
  const others = members.filter((m) => m.user_id !== user?.id);
  const otherOwners = others.filter((m) => m.is_owner);
  const isLastOwner = isOwner && membersQuery.isSuccess && otherOwners.length === 0;

  // ---- name/description (admin only) ----
  const {
    control,
    handleSubmit,
    reset,
    // `dirtyFields` is read here so that it is tracked: `keepDirtyValues` below.
    formState: { errors, isDirty, dirtyFields: _dirty },
  } = useForm<TenantUpdate>({
    resolver: zodResolver(TenantUpdateSchema),
    defaultValues: { name: "", description: "" },
  });

  const seeded = useRef<string | null>(null);
  useEffect(() => {
    if (isOpen && tenantQuery.data) {
      // A refetch never replaces what is being typed (#565); another
      // workspace's page starts from its own.
      const again = seeded.current === tenantQuery.data.id;
      seeded.current = tenantQuery.data.id;
      reset(
        {
          name: tenantQuery.data.name,
          description: tenantQuery.data.description ?? "",
        },
        again ? { keepDirtyValues: true } : undefined,
      );
    }
  }, [isOpen, tenantQuery.data, reset]);

  const updateMutation = useMutation({
    mutationFn: (input: TenantUpdate) => updateTenant(id, input),
    onSuccess: async (saved) => {
      reset({ name: saved.name, description: saved.description ?? "" });
      queryClient.invalidateQueries({ queryKey: ["tenant", id] });
      await refreshTenants();
    },
  });

  // ---- two-factor policy (admin only, #414) ----
  // A 409 (the admin's own account has no two-factor) is the global toast.
  const mfaPolicyMutation = useMutation({
    mutationFn: (on: boolean) => setTenantMfaPolicy(id, on),
    onSuccess: async () => {
      queryClient.invalidateQueries({ queryKey: ["tenant", id] });
      await refreshTenants();
    },
  });

  // ---- invite (admin only) ----
  const invalidateMembers = () =>
    queryClient.invalidateQueries({ queryKey: ["tenant", id, "members"] });
  const invalidateInvitations = () =>
    queryClient.invalidateQueries({ queryKey: ["tenant", id, "invitations"] });

  // Resend = the same identifier, role and end of the access again: the server
  // replaces the pending row and sends it anew.
  const [busyInvitationId, setBusyInvitationId] = useState<string | null>(null);
  const resendMutation = useMutation({
    mutationFn: (input: InvitationCreate) => createTenantInvitation(id, input),
    meta: { conflict: t("settings.invite.conflict") },
    onSuccess: () => {
      invalidateInvitations();
      toast.success(t("settings.invite.resent"));
    },
    onSettled: () => setBusyInvitationId(null),
  });
  const cancelMutation = useMutation({
    mutationFn: (invId: string) => cancelTenantInvitation(id, invId),
    onSuccess: () => {
      invalidateInvitations();
    },
    onSettled: () => setBusyInvitationId(null),
  });

  // ---- per-member role change / remove (admin only, an owner by owners) ----
  // My own role is what the page's controls are drawn from (#566), and a new
  // owner may keep a workspace that was going: the tenants too, also after a
  // refusal, which may mean that a role changed meanwhile.
  const reloadRoles = () => Promise.all([invalidateMembers(), refreshTenants()]);

  // The only owner names another one first (#738). Also when the API is the
  // one to say so: the others may have gone since the list was read.
  const askForNewOwner = (wants: "leave" | TenantRole) => {
    setLastOwnerWants(wants);
    setAskLastOwner(true);
  };
  const isLastOwnerError = (err: unknown) => err instanceof ApiError && err.code === "last_owner";

  // An admin's or an owner's access has no end and no sites (#742): said, since
  // both were somebody's choice.
  const sayEndDropped = (m: TenantMember) => {
    if (m.sites) toast.success(t(m.access_ends_at ? "access.droppedBoth" : "access.droppedSites", { name: memberName(m) }));
    else if (m.access_ends_at) toast.success(t("access.dropped", { name: memberName(m) }));
  };

  const roleMutation = useMutation({
    meta: { errorToast: (err) => !isLastOwnerError(err) },
    mutationFn: ({ member: m, role }: { member: TenantMember; role: TenantRole }) =>
      // "Admin" on an owner is no change for the API: the mark goes apart.
      m.is_owner && role === "admin"
        ? removeTenantOwner(id, m.user_id)
        : updateTenantMemberRole(id, m.user_id, role),
    onSuccess: (_, { member: m, role }) => {
      if (role === "admin") sayEndDropped(m);
    },
    onError: (err, { role }) => {
      if (isLastOwnerError(err)) askForNewOwner(role);
    },
    onSettled: () => reloadRoles(),
  });

  const ownerMutation = useMutation({
    meta: { errorToast: false }, // shown in the dialog (#287)
    mutationFn: (m: TenantMember) => addTenantOwner(id, m.user_id),
    onSuccess: (_, m) => {
      setConfirmOwner(false);
      sayEndDropped(m);
    },
    onSettled: () => reloadRoles(),
  });

  const removeMutation = useMutation({
    mutationFn: (userId: string) => removeTenantMember(id, userId),
    onSettled: () => reloadRoles(),
  });

  const changeRole = (m: TenantMember, to: MemberRole) => {
    if (to === memberRole(m)) return;
    if (to === "owner") {
      ownerMutation.reset();
      setNewOwner(m);
      setConfirmOwner(true);
    } else if (isLastOwner && m.is_owner) {
      askForNewOwner(to);
    } else {
      roleMutation.mutate({ member: m, role: to });
    }
  };

  // ---- leave / delete / convert: the workspace is gone for me, so drop to
  // Personal, else to another tenant (#735), and land on the Home, which
  // exists there ----
  const leaveWorkspace = async () => {
    // The user first: it says whether there is a Personal to fall back to
    // (converting this one brought it back, #735).
    await refresh();
    await refreshTenants();
    setActiveTenant(null);
    navigate("/", { replace: true });
  };

  const leaveMutation = useMutation({
    meta: { errorToast: (err) => !isLastOwnerError(err) },
    mutationFn: () => removeTenantMember(id, user!.id),
    onSuccess: async () => {
      setConfirmLeave(false);
      await leaveWorkspace();
    },
    onError: (err) => {
      setConfirmLeave(false);
      void reloadRoles();
      if (isLastOwnerError(err)) askForNewOwner("leave");
    },
  });

  const convertMutation = useMutation({
    mutationFn: () => convertTenantToPersonal(id),
    onSuccess: async () => {
      setConfirmConvert(false);
      // Land in Personal, where the data now lives.
      await leaveWorkspace();
      queryClient.invalidateQueries();
    },
    onError: () => setConfirmConvert(false),
  });

  const tenant = tenantQuery.data;
  usePageTitle(tenant?.name, t("settings.title"));
  const tabs = TABS.filter(
    (tab) =>
      isAdmin ||
      (tab.id === "backup" ? canExport : !ADMIN_ONLY.has(tab.id) && !(tab.id === "members" && mine?.sites)),
  );
  const requested = params.get("tab");
  const selectedTab = tabs.some((tab) => tab.id === requested) ? requested! : "general";
  const setSelectedTab = (key: string) =>
    setParams(key === "general" ? {} : { tab: key }, { replace: true });

  if (tenantQuery.isLoading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner color="accent" size="lg" />
      </div>
    );
  }
  if (tenantQuery.isError || !tenant || !myRole) {
    return (
      <NotFound
        icon={<Building2 size={22} />}
        what={t("common:entities.workspace")}
        back={{ to: "/", label: t("layout:sidebar.dashboard") }}
      />
    );
  }

  return (
    <OnPageContext.Provider value={true}>
      <header className="min-w-0">
        <h1 className="flex flex-wrap items-center gap-3 text-2xl font-semibold tracking-tight">
          <span className="min-w-0 break-words">{tenant.name}</span>
          <Chip uppercase>{roleLabel(myRole)}</Chip>
        </h1>
        <p className="mt-1 text-sm text-default-500">
          {t("settings.title")}
          {tenant.description ? ` · ${tenant.description}` : ""}
        </p>
      </header>

      <WorkspaceTabs
        label={t("settings.tabsLabel")}
        tabs={tabs.map((tab) => ({ ...tab, label: t(`settings.tabs.${tab.id}`) }))}
        selectedKey={selectedTab}
        onSelectionChange={setSelectedTab}>
                  {/* ============================ GENERAL ============================ */}
                  <WorkspacePanel id="general" className={isAdmin ? "lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]" : "max-w-3xl"}>
                    <ModalSection icon={Building2} title={t("settings.details")}>
                      {isAdmin ? (
                        <form
                          onSubmit={handleSubmit((data) =>
                            updateMutation.mutate(data),
                          )}
                          className="space-y-4">
                          <div>
                            <label htmlFor="tenant-name" className={fieldLabel}>
                              {t("common:fields.name")}
                            </label>
                            <Controller
                              control={control}
                              name="name"
                              render={({ field }) => (
                                <TextInput
                                  {...field}
                                  id="tenant-name"
                                  aria-label={t("common:fields.name")}
                                  isInvalid={!!errors.name}
                                  errorMessage={errors.name?.message}
                                />
                              )}
                            />
                          </div>
                          <div>
                            <label
                              htmlFor="tenant-description"
                              className={fieldLabel}>
                              {t("common:fields.description")}{" "}
                              <span className={fieldLabelSuffix}>
                                {t("settings.optionalSuffix")}
                              </span>
                            </label>
                            <Controller
                              control={control}
                              name="description"
                              render={({ field }) => (
                                <TextAreaInput
                                  {...field}
                                  id="tenant-description"
                                  aria-label={t("common:fields.description")}
                                  value={field.value ?? ""}
                                  minRows={2}
                                  isInvalid={!!errors.description}
                                  errorMessage={errors.description?.message}
                                />
                              )}
                            />
                          </div>
                          <div className="flex justify-end">
                            <Button
                              type="submit"
                              variant="primary"
                              size="sm"
                              className="font-medium"
                              isDisabled={!isDirty}
                              isLoading={updateMutation.isPending}>
                              {t("settings.saveChanges")}
                            </Button>
                          </div>
                        </form>
                      ) : (
                        <dl className="space-y-3">
                          <div>
                            <dt className={fieldLabel}>{t("common:fields.name")}</dt>
                            <dd className="text-sm">{tenant.name}</dd>
                          </div>
                          <div>
                            <dt className={fieldLabel}>{t("common:fields.description")}</dt>
                            <dd className="text-sm text-default-500">
                              {tenant.description || "—"}
                            </dd>
                          </div>
                        </dl>
                      )}
                    </ModalSection>
                    {isAdmin && (
                      <ModalSection icon={ShieldCheck} title={t("settings.mfaPolicy.title")}>
                        <ToggleSwitch
                          size="sm"
                          isSelected={tenant.require_mfa}
                          isDisabled={mfaPolicyMutation.isPending}
                          onValueChange={(on) => mfaPolicyMutation.mutate(on)}
                          className="py-1">
                          <span className="ml-1 flex min-w-0 flex-col">
                            <span className="text-sm font-medium">
                              {t("settings.mfaPolicy.label")}
                            </span>
                            <span className="text-xs text-default-400">
                              {t("settings.mfaPolicy.hint")}
                            </span>
                          </span>
                        </ToggleSwitch>
                      </ModalSection>
                    )}
                  </WorkspacePanel>

                  {/* ============================ MEMBERS ============================ */}
                  <WorkspacePanel id="members">
                    <ModalSection
                      icon={Users}
                      title={
                        <>
                          {t("settings.members")}
                          {members.length > 0 && <span className="ml-2 text-default-400">{members.length}</span>}
                        </>
                      }
                      right={
                        isAdmin ? (
                          <Button
                            variant="primary"
                            size="sm"
                            className="font-medium"
                            startContent={<UserPlus size={14} />}
                            onPress={() => setInviteOpen(true)}>
                            {t("settings.invite.title")}
                          </Button>
                        ) : undefined
                      }>
                      {membersQuery.isLoading ? (
                        <div className="flex items-center justify-center py-10">
                          <Spinner color="accent" size="md" />
                        </div>
                      ) : membersQuery.isError ? (
                        <p role="alert" className="text-xs text-danger">
                          {t("settings.membersLoadError")}
                        </p>
                      ) : (
                        <ul className="@container divide-y divide-foreground/[0.06]">
                          {members.map((m) => {
                            const isMe = m.user_id === user?.id;
                            // An owner is the owners' business.
                            const canChange = isAdmin && (isOwner || !m.is_owner);
                            const canEnd = canChange && m.role !== "admin";
                            return (
                              <li
                                key={m.user_id}
                                className={cn(
                                  "flex items-center gap-3 py-3 first:pt-0 last:pb-0",
                                  // Three controls don't fit next to a name.
                                  canEnd && "@max-lg:flex-wrap",
                                )}>
                                <UserAvatar
                                  avatarBase64={m.avatar_base64}
                                  gravatarUrl={m.gravatar_url}
                                  name={m.full_name ?? m.username}
                                  size="sm"
                                />
                                <div className="min-w-0 flex-1">
                                  <p className="break-words text-sm font-medium">
                                    {m.full_name ?? m.username}
                                    {isMe && (
                                      <span className="font-normal text-default-400">
                                        {" "}
                                        {t("settings.you")}
                                      </span>
                                    )}
                                  </p>
                                  <p className="break-all font-mono text-[11px] text-default-500">
                                    @{m.username}
                                    {m.email ? ` · ${m.email}` : ""}
                                  </p>
                                  {(m.sites || m.access_ends_at) && (
                                    <p className={facts}>
                                      {m.sites && <SitesFact sites={m.sites} />}
                                      {m.access_ends_at && <AccessEndFact at={m.access_ends_at} />}
                                    </p>
                                  )}
                                </div>

                                <div
                                  className={cn(
                                    "flex shrink-0 items-center gap-2",
                                    canEnd && "@max-lg:basis-full @max-lg:pl-11",
                                  )}>
                                  {canEnd && (
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      className="shrink-0 font-medium"
                                      startContent={<Eye size={14} />}
                                      aria-label={t("access.for", { username: m.username })}
                                      onPress={() => {
                                        setAccessOf(m);
                                        setAccessOpen(true);
                                      }}>
                                      {t("access.button")}
                                    </Button>
                                  )}
                                  {canChange ? (
                                    <SelectInput
                                      aria-label={t("settings.roleFor", { username: m.username })}
                                      size="sm"
                                      className="w-32 shrink-0"
                                      value={memberRole(m)}
                                      isDisabled={roleMutation.isPending}
                                      onChange={(k) => {
                                        if (k) changeRole(m, k as MemberRole);
                                      }}>
                                      {(isOwner ? MEMBER_ROLES : TENANT_ROLES).map((r) => (
                                        <SelectItem
                                          key={r}
                                          id={r}
                                          textValue={roleLabel(r)}>
                                          {roleLabel(r)}
                                        </SelectItem>
                                      ))}
                                    </SelectInput>
                                  ) : (
                                    <span className="w-32 shrink-0 pr-1 text-right text-xs text-default-500">
                                      {roleLabel(memberRole(m))}
                                    </span>
                                  )}

                                  {canChange && !isMe && (
                                    <Button
                                      isIconOnly
                                      size="sm"
                                      variant="ghost"
                                      className="shrink-0 !rounded-full text-danger"
                                      isLoading={
                                        removeMutation.isPending &&
                                        removingUserId === m.user_id
                                      }
                                      onPress={() => {
                                        setRemovingUserId(m.user_id);
                                        removeMutation.mutate(m.user_id);
                                      }}
                                      aria-label={t("settings.remove", { username: m.username })}>
                                      <Trash2 size={15} />
                                    </Button>
                                  )}
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </ModalSection>

                    {isAdmin && invitations.length > 0 && (
                      <ModalSection
                        icon={Mail}
                        title={t("settings.invite.pending")}
                        right={
                          <span className="text-xs text-default-400">
                            {invitations.length}
                          </span>
                        }>
                        <ul className="divide-y divide-foreground/[0.06]">
                          {invitations.map((inv) => {
                            const busy = busyInvitationId === inv.id;
                            const ended = accessEnded(inv.access_ends_at);
                            return (
                              <li
                                key={inv.id}
                                className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0">
                                <div className="min-w-[12rem] flex-1">
                                  <p className="break-all font-mono text-sm">
                                    {inv.identifier}
                                  </p>
                                  <p className="text-[11px] text-default-500">
                                    {t("settings.invite.rowMeta", {
                                      role: roleLabel(inv.role),
                                      sent: formatDate(inv.created_at),
                                      expires: formatDate(inv.expires_at),
                                    })}
                                  </p>
                                  {ended ? (
                                    <p className="mt-1 text-xs text-danger">{t("errors:invitation_access_ended")}</p>
                                  ) : (
                                    (inv.sites || inv.access_ends_at) && (
                                      <p className={facts}>
                                        {inv.sites && <SitesFact sites={inv.sites} />}
                                        {inv.access_ends_at && (
                                          <Fact icon={Calendar}>{t("access.until", { date: lastDay(inv.access_ends_at) })}</Fact>
                                        )}
                                      </p>
                                    )
                                  )}
                                </div>
                                {!ended && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="shrink-0 font-medium"
                                    isDisabled={busy}
                                    isLoading={
                                      busy && resendMutation.isPending
                                    }
                                    onPress={() => {
                                      setBusyInvitationId(inv.id);
                                      resendMutation.mutate({
                                        identifier: inv.identifier,
                                        role: inv.role,
                                        access_ends_at: inv.access_ends_at,
                                        sites: inv.sites,
                                      });
                                    }}>
                                    {t("settings.invite.resend")}
                                  </Button>
                                )}
                                <Button
                                  size="sm"
                                  variant="danger-soft"
                                  className="shrink-0 font-medium"
                                  isDisabled={busy}
                                  isLoading={busy && cancelMutation.isPending}
                                  onPress={() => {
                                    setBusyInvitationId(inv.id);
                                    cancelMutation.mutate(inv.id);
                                  }}>
                                  {t("common:actions.cancel")}
                                </Button>
                              </li>
                            );
                          })}
                        </ul>
                      </ModalSection>
                    )}
                  </WorkspacePanel>

                  {/* ======================== ADMIN-ONLY TABS ======================== */}
                  {isAdmin && (
                    <WorkspacePanel id="tokens">
                      <TenantTokensSection tenantId={id} tenantName={tenant.name} />
                    </WorkspacePanel>
                  )}
                  {canExport && (
                    <WorkspacePanel id="backup" className="max-w-3xl">
                      <BackupSection
                        tenant={{ id, name: tenant.name }}
                        canImport={isAdmin && !mine?.read_only}
                      />
                    </WorkspacePanel>
                  )}
                  {isAdmin && (
                    <WorkspacePanel id="wifi" className="max-w-3xl">
                      <WifiVaultSection tenant={id} />
                    </WorkspacePanel>
                  )}
                  {isAdmin && (
                    <WorkspacePanel id="audit">
                      <AuditLog tenantId={id} />
                    </WorkspacePanel>
                  )}

                  {/* ============================= DANGER ============================= */}
                  <WorkspacePanel id="danger" className="max-w-3xl">
                    <ModalSection icon={LogOut} title={t("settings.leave.title")}>
                      <p className="-mt-2 text-xs leading-relaxed text-default-500">
                        {isLastOwner
                          ? t("settings.leave.lastOwner")
                          : t("settings.leave.hint")}
                      </p>
                      <Button
                        variant="danger-soft"
                        size="sm"
                        className="self-start font-medium"
                        startContent={<LogOut size={14} />}
                        onPress={() =>
                          isLastOwner ? askForNewOwner("leave") : setConfirmLeave(true)
                        }>
                        {t("settings.leave.button")}
                      </Button>
                    </ModalSection>

                    {isOwner && (
                      <ModalSection icon={User} title={t("settings.convert.title")}>
                        <p className="-mt-2 text-xs leading-relaxed text-default-500">
                          {t("settings.convert.hint")}
                        </p>
                        <Button
                          variant="danger-soft"
                          size="sm"
                          className="self-start font-medium"
                          startContent={<UserMinus size={14} />}
                          isLoading={convertMutation.isPending}
                          onPress={() => setConfirmConvert(true)}>
                          {t("settings.convert.title")}
                        </Button>
                      </ModalSection>
                    )}

                    {isOwner && (
                      <ModalSection icon={Trash2} title={t("settings.delete.title")}>
                        <p className="-mt-2 text-xs leading-relaxed text-default-500">
                          {t("settings.delete.hint")}
                        </p>
                        <Button
                          variant="danger"
                          size="sm"
                          className="self-start font-medium"
                          startContent={<Trash2 size={14} />}
                          onPress={() => setConfirmDelete(true)}>
                          {t("settings.delete.button")}
                        </Button>
                      </ModalSection>
                    )}
                  </WorkspacePanel>
      </WorkspaceTabs>
      {/* Leave, delete, convert: asked before they happen. */}
      <>
          <ConfirmDialog
            isOpen={confirmLeave}
            onClose={() => setConfirmLeave(false)}
            onConfirm={() => leaveMutation.mutate()}
            title={t("settings.leave.confirmTitle", { name: tenant.name })}
            description={t("settings.leave.confirmDescription")}
            confirmLabel={t("settings.leave.button")}
            cancelLabel={t("common:actions.cancel")}
            variant="danger"
            icon={<LogOut size={18} strokeWidth={2} />}
            isLoading={leaveMutation.isPending}
          />

          {isAdmin && (
            <InviteDialog
              tenant={{ id, name: tenant.name }}
              isOpen={inviteOpen}
              onClose={() => setInviteOpen(false)}
              onInvited={invalidateInvitations}
            />
          )}
          {accessOf && (
            <AccessDialog
              tenant={{ id, name: tenant.name }}
              member={accessOf}
              isOpen={accessOpen}
              onClose={() => setAccessOpen(false)}
              onSettled={() => void reloadRoles()}
            />
          )}
          <LastOwnerDialog
            tenant={tenant}
            myId={user!.id}
            others={others}
            wants={lastOwnerWants}
            isOpen={askLastOwner}
            onClose={() => setAskLastOwner(false)}
            onNamed={() => void reloadRoles()}
            onDone={async () => {
              setAskLastOwner(false);
              await (lastOwnerWants === "leave" ? leaveWorkspace() : reloadRoles());
            }}
            onDelete={() => {
              setAskLastOwner(false);
              setConfirmDelete(true);
            }}
          />

          <ConfirmDialog
            isOpen={confirmOwner}
            onClose={() => setConfirmOwner(false)}
            onConfirm={() => newOwner && ownerMutation.mutate(newOwner)}
            title={t("settings.owner.confirmTitle", { name: newOwner ? memberName(newOwner) : "" })}
            description={t("settings.owner.confirmDescription")}
            confirmLabel={t("settings.owner.confirm")}
            variant="warning"
            icon={<UserPlus size={18} strokeWidth={2} />}
            isLoading={ownerMutation.isPending}
            error={ownerMutation.isError && formatApiError(ownerMutation.error)}
          />

          <DeleteTenantDialog
            tenant={tenant}
            others={others}
            isOpen={confirmDelete}
            onClose={() => setConfirmDelete(false)}
            onDeleted={async () => {
              setConfirmDelete(false);
              await leaveWorkspace();
            }}
          />

          <ConfirmDialog
            isOpen={confirmConvert}
            onClose={() => setConfirmConvert(false)}
            onConfirm={() => convertMutation.mutate()}
            title={t("settings.convert.confirmTitle", { name: tenant.name })}
            description={
              <>
                <Trans
                  t={t}
                  i18nKey="settings.convert.confirmDescription"
                  components={{ b: <span className="font-medium text-foreground" /> }}
                />
                <p className="mt-2">{t("settings.convert.tokens")}</p>
                {otherOwners.length > 0 && (
                  <p className="mt-2">
                    {t("settings.owner.others", {
                      names: formatList(otherOwners.map(memberName)),
                    })}
                  </p>
                )}
              </>
            }
            confirmLabel={t("settings.convert.title")}
            cancelLabel={t("common:actions.cancel")}
            variant="danger"
            icon={<UserMinus size={18} strokeWidth={2} />}
            isLoading={convertMutation.isPending}
          />
      </>
    </OnPageContext.Provider>
  );
}
