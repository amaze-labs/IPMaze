import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Spinner, toast } from "@heroui/react";
import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Building2,
  Download,
  History,
  Key,
  KeyRound,
  LogOut,
  Trash2,
  TriangleAlert,
  UserMinus,
  UserPlus,
  Users,
} from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import {
  TenantUpdate,
  TenantUpdateSchema,
  InvitationCreate,
  InvitationCreateSchema,
  TenantRole,
  TENANT_ROLES,
} from "@/api/schemas";
import {
  getTenant,
  setTenantMfaPolicy,
  updateTenant,
  deleteTenant,
  listTenantMembers,
  createTenantInvitation,
  listTenantInvitations,
  cancelTenantInvitation,
  updateTenantMemberRole,
  removeTenantMember,
} from "@/api/endpoints/tenants";
import { convertTenantToPersonal } from "@/api/endpoints/workspace";
import { formatApiError } from "@/api/client";
import { useAuth } from "@/auth/AuthContext";
import { useTenant } from "@/auth/TenantContext";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { UserAvatar } from "@/components/common/UserAvatar";
import {
  type SettingsTab,
  SettingsPanel,
  SettingsTabs,
  settingsModalClassName,
} from "@/components/settings/SettingsTabs";
import { TenantTokensSection } from "@/components/tenants/TenantTokensSection";
import { TenantBackupSection } from "@/components/tenants/TenantBackupSection";
import { AuditLogSection } from "@/components/tenants/AuditLogSection";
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
import { formatDate } from "@/lib/formatDate";
import { ERROR_TOAST_MS } from "@/lib/mutationErrors";
import { WifiVaultSection } from "@/components/wifis/WifiVaultSection";
import {
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalSection,
} from "@/components/ui/Modal";

// Tokens, Backup, Wi-Fi passwords and Audit log are admin-only (the API
// refuses the rest).
const TABS = [
  { id: "general", icon: Building2 },
  { id: "members", icon: Users },
  { id: "tokens", icon: Key },
  { id: "backup", icon: Download },
  { id: "wifi", icon: KeyRound },
  { id: "audit", icon: History },
  { id: "danger", icon: TriangleAlert },
] as const;
const ADMIN_ONLY = new Set<string>(["tokens", "backup", "wifi", "audit"]);

/**
 * A shared workspace's settings (#290), opened from the workspace switcher's
 * "Manage tenant": the same shape as the user's Settings modal — the
 * editors' width, one fixed height, a tab per concern.
 */
export function TenantSettingsModal({
  tenantId,
  onClose,
}: {
  /** The workspace to manage; null = closed. */
  tenantId: string | null;
  onClose: () => void;
}) {
  const { t } = useTranslation(["tenants", "common"]);
  const roleLabel = (r: TenantRole) => t(`roles.${r}`);
  const isOpen = tenantId !== null;
  const id = tenantId ?? "";
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user, refresh } = useAuth();
  const { tenants, refreshTenants, setActiveTenant } = useTenant();

  // My role comes from the membership list TenantContext already holds — no
  // extra request. If it's not there, I'm not a member.
  const myRole = useMemo(
    () => tenants.find((t) => t.id === tenantId)?.role ?? null,
    [tenants, tenantId],
  );
  const isAdmin = myRole === "admin";

  const [selectedTab, setSelectedTab] = useState("general");
  // A mutation's error (404 user-not-found, 409 already-member, 409
  // last-admin, 403 …) is the cache's toast (#287). This one is for the
  // backup section's errors that are not a mutation's: an export, a file read.
  const reportError = (err: unknown) =>
    toast.danger(formatApiError(err), { timeout: ERROR_TOAST_MS });

  const [confirmLeave, setConfirmLeave] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmConvert, setConfirmConvert] = useState(false);
  const [removingUserId, setRemovingUserId] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) setSelectedTab("general");
  }, [isOpen, tenantId]);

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
  const adminCount = members.filter((m) => m.role === "admin").length;
  const isLastAdmin = isAdmin && adminCount <= 1;

  // ---- name/description (admin only) ----
  const {
    control,
    handleSubmit,
    reset,
    formState: { errors, isDirty },
  } = useForm<TenantUpdate>({
    resolver: zodResolver(TenantUpdateSchema),
    defaultValues: { name: "", description: "" },
  });

  useEffect(() => {
    if (isOpen && tenantQuery.data) {
      reset({
        name: tenantQuery.data.name,
        description: tenantQuery.data.description ?? "",
      });
    }
  }, [isOpen, tenantQuery.data, reset]);

  const updateMutation = useMutation({
    mutationFn: (input: TenantUpdate) => updateTenant(id, input),
    onSuccess: async () => {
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
  const inviteForm = useForm<InvitationCreate>({
    resolver: zodResolver(InvitationCreateSchema),
    defaultValues: { identifier: "", role: "viewer" },
  });

  const invalidateMembers = () =>
    queryClient.invalidateQueries({ queryKey: ["tenant", id, "members"] });
  const invalidateInvitations = () =>
    queryClient.invalidateQueries({ queryKey: ["tenant", id, "invitations"] });

  const [inviteSent, setInviteSent] = useState(false);
  const inviteMutation = useMutation({
    mutationFn: (input: InvitationCreate) => createTenantInvitation(id, input),
    meta: { conflict: t("settings.invite.conflict") },
    onSuccess: () => {
      inviteForm.reset({ identifier: "", role: "viewer" });
      invalidateInvitations();
      setInviteSent(true);
      setTimeout(() => setInviteSent(false), 1500);
    },
  });

  // Resend = the same identifier + role again: the server replaces the
  // pending row and sends it anew.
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

  // ---- per-member role change / remove (admin only) ----
  const roleMutation = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: TenantRole }) =>
      updateTenantMemberRole(id, userId, role),
    onSuccess: () => {
      invalidateMembers();
    },
  });

  const removeMutation = useMutation({
    mutationFn: (userId: string) => removeTenantMember(id, userId),
    onSuccess: () => {
      invalidateMembers();
    },
  });

  // ---- leave / delete / convert: the workspace is gone for me, so close,
  // drop to Personal (the first tenant while it is hidden, #294) and land on
  // a page that exists there ----
  const leaveWorkspace = async () => {
    onClose();
    // The user first: a convert just cleared their hide-Personal preference
    // and a deleted default tenant brought Personal back (#294), and the
    // scope fallback below reads it.
    await refresh();
    await refreshTenants();
    setActiveTenant(null);
    navigate("/sites");
  };

  const leaveMutation = useMutation({
    mutationFn: () => removeTenantMember(id, user!.id),
    onSuccess: async () => {
      setConfirmLeave(false);
      await leaveWorkspace();
    },
    onError: () => setConfirmLeave(false),
  });

  const deleteMutation = useMutation({
    mutationFn: () => deleteTenant(id),
    onSuccess: async () => {
      setConfirmDelete(false);
      await leaveWorkspace();
    },
    onError: () => setConfirmDelete(false),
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
  const tabs: SettingsTab[] = TABS.filter((tab) => isAdmin || !ADMIN_ONLY.has(tab.id)).map(
    ({ id, icon }) => ({ id, icon, label: t(`settings.tabs.${id}`) }),
  );

  return (
    <>
      <Modal
        isOpen={isOpen}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        size="2xl"
        className={settingsModalClassName}
      >
        {(close) => (
          <>
            <ModalHeader
              title={t("settings.title")}
              context={
                tenant ? (
                  <Trans
                    t={t}
                    i18nKey="settings.context"
                    values={{ name: tenant.name, role: myRole ? roleLabel(myRole) : "—" }}
                    components={{ b: <span className="font-medium text-foreground" /> }}
                  />
                ) : undefined
              }
            />

            <ModalBody className="py-4">
              {tenantQuery.isLoading ? (
                <div className="flex flex-1 items-center justify-center py-24">
                  <Spinner color="accent" size="lg" />
                </div>
              ) : tenantQuery.isError || !tenant ? (
                <p className="py-12 text-center text-sm text-default-500">
                  {(tenantQuery.error as Error | null)?.message ||
                    t("settings.loadError")}
                </p>
              ) : (
                <SettingsTabs
                  label={t("settings.tabsLabel")}
                  tabs={tabs}
                  selectedKey={selectedTab}
                  onSelectionChange={setSelectedTab}>
                  {/* ============================ GENERAL ============================ */}
                  <SettingsPanel id="general">
                    <ModalSection title={t("settings.details")}>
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
                      <ModalSection title={t("settings.mfaPolicy.title")}>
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
                  </SettingsPanel>

                  {/* ============================ MEMBERS ============================ */}
                  <SettingsPanel id="members">
                    {isAdmin && (
                      <ModalSection title={t("settings.invite.title")}>
                        <form
                          onSubmit={inviteForm.handleSubmit((data) =>
                            inviteMutation.mutate(data),
                          )}>
                          {/* Input, role and button share one top-aligned
                              row; the validation message goes BELOW it, so
                              an error never stretches the controls. */}
                          <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
                            <Controller
                              control={inviteForm.control}
                              name="identifier"
                              render={({ field }) => (
                                <TextInput
                                  {...field}
                                  aria-label={t("settings.identifier")}
                                  placeholder={t("settings.identifier")}
                                  className="flex-1"
                                  isInvalid={!!inviteForm.formState.errors.identifier}
                                />
                              )}
                            />
                            <Controller
                              control={inviteForm.control}
                              name="role"
                              render={({ field }) => (
                                <SelectInput
                                  aria-label={t("common:fields.role")}
                                  className="sm:w-36 sm:shrink-0"
                                  value={field.value}
                                  onChange={(k) =>
                                    field.onChange(k == null ? "" : String(k))
                                  }>
                                  {TENANT_ROLES.map((r) => (
                                    <SelectItem
                                      key={r}
                                      id={r}
                                      textValue={roleLabel(r)}>
                                      {roleLabel(r)}
                                    </SelectItem>
                                  ))}
                                </SelectInput>
                              )}
                            />
                            <Button
                              type="submit"
                              variant="outline"
                              className="font-medium sm:shrink-0"
                              startContent={<UserPlus size={15} />}
                              isLoading={inviteMutation.isPending}>
                              {inviteSent
                                ? t("settings.invite.sent")
                                : t("settings.invite.send")}
                            </Button>
                          </div>
                          {inviteForm.formState.errors.identifier && (
                            <p
                              className="mt-1.5 pl-1 text-[11px] text-danger"
                              role="alert">
                              {inviteForm.formState.errors.identifier.message}
                            </p>
                          )}
                        </form>
                      </ModalSection>
                    )}

                    <ModalSection
                      title={t("settings.members")}
                      right={
                        members.length > 0 ? (
                          <span className="text-xs text-default-400">
                            {members.length}
                          </span>
                        ) : undefined
                      }>
                      {membersQuery.isLoading ? (
                        <div className="flex items-center justify-center py-10">
                          <Spinner color="accent" size="md" />
                        </div>
                      ) : (
                        <ul className="divide-y divide-foreground/[0.06]">
                          {members.map((m) => {
                            const isMe = m.user_id === user?.id;
                            const isOnlyAdmin =
                              m.role === "admin" && adminCount <= 1;
                            return (
                              <li
                                key={m.user_id}
                                className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
                                <UserAvatar
                                  avatarBase64={m.avatar_base64}
                                  gravatarUrl={m.gravatar_url}
                                  name={m.full_name ?? m.username}
                                  size="sm"
                                />
                                <div className="min-w-0 flex-1">
                                  <p className="truncate text-sm font-medium">
                                    {m.full_name ?? m.username}
                                    {isMe && (
                                      <span className="font-normal text-default-400">
                                        {" "}
                                        {t("settings.you")}
                                      </span>
                                    )}
                                  </p>
                                  <p className="truncate font-mono text-[11px] text-default-500">
                                    @{m.username}
                                    {m.email ? ` · ${m.email}` : ""}
                                  </p>
                                </div>

                                {isAdmin ? (
                                  <SelectInput
                                    aria-label={t("settings.roleFor", { username: m.username })}
                                    size="sm"
                                    className="w-32 shrink-0"
                                    value={m.role}
                                    // Guard the last admin in the UI too;
                                    // the backend 409s anyway.
                                    isDisabled={
                                      isOnlyAdmin || roleMutation.isPending
                                    }
                                    onChange={(k) => {
                                      const role = k as TenantRole | null;
                                      if (role && role !== m.role) {
                                        roleMutation.mutate({
                                          userId: m.user_id,
                                          role,
                                        });
                                      }
                                    }}>
                                    {TENANT_ROLES.map((r) => (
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
                                    {roleLabel(m.role)}
                                  </span>
                                )}

                                {isAdmin && !isMe && (
                                  <Button
                                    isIconOnly
                                    size="sm"
                                    variant="ghost"
                                    className="shrink-0 !rounded-full text-danger"
                                    isDisabled={isOnlyAdmin}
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
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </ModalSection>

                    {isAdmin && invitations.length > 0 && (
                      <ModalSection
                        title={t("settings.invite.pending")}
                        right={
                          <span className="text-xs text-default-400">
                            {invitations.length}
                          </span>
                        }>
                        <ul className="divide-y divide-foreground/[0.06]">
                          {invitations.map((inv) => {
                            const busy = busyInvitationId === inv.id;
                            return (
                              <li
                                key={inv.id}
                                className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
                                <div className="min-w-0 flex-1">
                                  <p className="truncate font-mono text-sm">
                                    {inv.identifier}
                                  </p>
                                  <p className="truncate text-[11px] text-default-500">
                                    {t("settings.invite.rowMeta", {
                                      role: roleLabel(inv.role),
                                      sent: formatDate(inv.created_at),
                                      expires: formatDate(inv.expires_at),
                                    })}
                                  </p>
                                </div>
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
                                    });
                                  }}>
                                  {t("settings.invite.resend")}
                                </Button>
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
                  </SettingsPanel>

                  {/* ======================== ADMIN-ONLY TABS ======================== */}
                  {isAdmin && (
                    <SettingsPanel id="tokens">
                      <TenantTokensSection tenantId={id} />
                    </SettingsPanel>
                  )}
                  {isAdmin && (
                    <SettingsPanel id="backup">
                      <TenantBackupSection
                        tenantId={id}
                        tenantName={tenant.name}
                        onError={reportError}
                      />
                    </SettingsPanel>
                  )}
                  {isAdmin && (
                    <SettingsPanel id="wifi">
                      <WifiVaultSection tenant={id} />
                    </SettingsPanel>
                  )}
                  {isAdmin && (
                    <SettingsPanel id="audit">
                      <AuditLogSection tenantId={id} tenantName={tenant.name} />
                    </SettingsPanel>
                  )}

                  {/* ============================= DANGER ============================= */}
                  <SettingsPanel id="danger">
                    <ModalSection title={t("settings.leave.title")}>
                      <p className="-mt-2 text-xs leading-relaxed text-default-500">
                        {isLastAdmin
                          ? t("settings.leave.lastAdmin")
                          : t("settings.leave.hint")}
                      </p>
                      <Button
                        variant="danger-soft"
                        size="sm"
                        className="self-start font-medium"
                        startContent={<LogOut size={14} />}
                        isDisabled={isLastAdmin}
                        onPress={() => setConfirmLeave(true)}>
                        {t("settings.leave.button")}
                      </Button>
                    </ModalSection>

                    {isAdmin && (
                      <ModalSection title={t("settings.convert.title")}>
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

                    {isAdmin && (
                      <ModalSection title={t("settings.delete.title")}>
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
                  </SettingsPanel>
                </SettingsTabs>
              )}
            </ModalBody>

            <ModalFooter className="pt-3">
              <Button variant="outline" size="sm" onPress={close}>
                {t("common:actions.done")}
              </Button>
            </ModalFooter>
          </>
        )}
      </Modal>

      {tenant && (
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

          <ConfirmDialog
            isOpen={confirmDelete}
            onClose={() => setConfirmDelete(false)}
            onConfirm={() => deleteMutation.mutate()}
            title={t("settings.delete.confirmTitle", { name: tenant.name })}
            description={
              <Trans
                t={t}
                i18nKey="settings.delete.confirmDescription"
                components={{ b: <span className="font-medium text-foreground" /> }}
              />
            }
            confirmLabel={t("settings.delete.button")}
            cancelLabel={t("common:actions.cancel")}
            variant="danger"
            icon={<Trash2 size={18} strokeWidth={2} />}
            isLoading={deleteMutation.isPending}
          />

          <ConfirmDialog
            isOpen={confirmConvert}
            onClose={() => setConfirmConvert(false)}
            onConfirm={() => convertMutation.mutate()}
            title={t("settings.convert.confirmTitle", { name: tenant.name })}
            description={
              <Trans
                t={t}
                i18nKey="settings.convert.confirmDescription"
                components={{ b: <span className="font-medium text-foreground" /> }}
              />
            }
            confirmLabel={t("settings.convert.title")}
            cancelLabel={t("common:actions.cancel")}
            variant="danger"
            icon={<UserMinus size={18} strokeWidth={2} />}
            isLoading={convertMutation.isPending}
          />
        </>
      )}
    </>
  );
}
