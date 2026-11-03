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
  LogOut,
  Trash2,
  TriangleAlert,
  UserMinus,
  UserPlus,
  Users,
} from "lucide-react";

import {
  TenantUpdate,
  TenantUpdateSchema,
  MemberAdd,
  MemberAddSchema,
  TenantRole,
  TENANT_ROLES,
} from "@/api/schemas";
import {
  getTenant,
  updateTenant,
  deleteTenant,
  listTenantMembers,
  addTenantMember,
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
  fieldLabel,
  fieldLabelSuffix,
} from "@/components/ui/fields";
import { ERROR_TOAST_MS } from "@/lib/mutationErrors";
import {
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalSection,
} from "@/components/ui/Modal";

const ROLE_LABEL: Record<TenantRole, string> = {
  admin: "Admin",
  manager: "Manager",
  viewer: "Viewer",
};

// Tokens, Backup and Audit log are admin-only (the API refuses the rest).
const TABS: readonly SettingsTab[] = [
  { id: "general", label: "General", icon: Building2 },
  { id: "members", label: "Members", icon: Users },
  { id: "tokens", label: "Tokens", icon: Key },
  { id: "backup", label: "Backup", icon: Download },
  { id: "audit", label: "Audit log", icon: History },
  { id: "danger", label: "Danger", icon: TriangleAlert },
];
const ADMIN_ONLY = new Set(["tokens", "backup", "audit"]);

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

  // ---- add member (admin only) ----
  const addForm = useForm<MemberAdd>({
    resolver: zodResolver(MemberAddSchema),
    defaultValues: { identifier: "", role: "viewer" },
  });

  const invalidateMembers = () =>
    queryClient.invalidateQueries({ queryKey: ["tenant", id, "members"] });

  const addMutation = useMutation({
    mutationFn: (input: MemberAdd) => addTenantMember(id, input),
    onSuccess: () => {
      addForm.reset({ identifier: "", role: "viewer" });
      invalidateMembers();
    },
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
  const tabs = isAdmin ? TABS : TABS.filter((t) => !ADMIN_ONLY.has(t.id));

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
              title="Workspace settings"
              context={
                tenant ? (
                  <>
                    {tenant.name} · your role{" "}
                    <span className="font-medium text-foreground">
                      {myRole ? ROLE_LABEL[myRole] : "—"}
                    </span>
                  </>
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
                    "Couldn't load this workspace. You may no longer be a member."}
                </p>
              ) : (
                <SettingsTabs
                  label="Workspace settings tabs"
                  tabs={tabs}
                  selectedKey={selectedTab}
                  onSelectionChange={setSelectedTab}>
                  {/* ============================ GENERAL ============================ */}
                  <SettingsPanel id="general">
                    <ModalSection title="Details">
                      {isAdmin ? (
                        <form
                          onSubmit={handleSubmit((data) =>
                            updateMutation.mutate(data),
                          )}
                          className="space-y-4">
                          <div>
                            <label htmlFor="tenant-name" className={fieldLabel}>
                              Name
                            </label>
                            <Controller
                              control={control}
                              name="name"
                              render={({ field }) => (
                                <TextInput
                                  {...field}
                                  id="tenant-name"
                                  aria-label="Name"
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
                              Description{" "}
                              <span className={fieldLabelSuffix}>
                                (optional)
                              </span>
                            </label>
                            <Controller
                              control={control}
                              name="description"
                              render={({ field }) => (
                                <TextAreaInput
                                  {...field}
                                  id="tenant-description"
                                  aria-label="Description"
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
                              Save changes
                            </Button>
                          </div>
                        </form>
                      ) : (
                        <dl className="space-y-3">
                          <div>
                            <dt className={fieldLabel}>Name</dt>
                            <dd className="text-sm">{tenant.name}</dd>
                          </div>
                          <div>
                            <dt className={fieldLabel}>Description</dt>
                            <dd className="text-sm text-default-500">
                              {tenant.description || "—"}
                            </dd>
                          </div>
                        </dl>
                      )}
                    </ModalSection>
                  </SettingsPanel>

                  {/* ============================ MEMBERS ============================ */}
                  <SettingsPanel id="members">
                    {isAdmin && (
                      <ModalSection title="Add member">
                        <form
                          onSubmit={addForm.handleSubmit((data) =>
                            addMutation.mutate(data),
                          )}>
                          {/* Input, role and button share one top-aligned
                              row; the validation message goes BELOW it, so
                              an error never stretches the controls. */}
                          <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
                            <Controller
                              control={addForm.control}
                              name="identifier"
                              render={({ field }) => (
                                <TextInput
                                  {...field}
                                  aria-label="Username or email"
                                  placeholder="Username or email"
                                  className="flex-1"
                                  isInvalid={!!addForm.formState.errors.identifier}
                                />
                              )}
                            />
                            <Controller
                              control={addForm.control}
                              name="role"
                              render={({ field }) => (
                                <SelectInput
                                  aria-label="Role"
                                  className="sm:w-36 sm:shrink-0"
                                  value={field.value}
                                  onChange={(k) =>
                                    field.onChange(k == null ? "" : String(k))
                                  }>
                                  {TENANT_ROLES.map((r) => (
                                    <SelectItem
                                      key={r}
                                      id={r}
                                      textValue={ROLE_LABEL[r]}>
                                      {ROLE_LABEL[r]}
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
                              isLoading={addMutation.isPending}>
                              Add
                            </Button>
                          </div>
                          {addForm.formState.errors.identifier && (
                            <p
                              className="mt-1.5 pl-1 text-[11px] text-danger"
                              role="alert">
                              {addForm.formState.errors.identifier.message}
                            </p>
                          )}
                        </form>
                      </ModalSection>
                    )}

                    <ModalSection
                      title="Members"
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
                                        (you)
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
                                    aria-label={`Role for ${m.username}`}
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
                                        textValue={ROLE_LABEL[r]}>
                                        {ROLE_LABEL[r]}
                                      </SelectItem>
                                    ))}
                                  </SelectInput>
                                ) : (
                                  <span className="w-32 shrink-0 pr-1 text-right text-xs text-default-500">
                                    {ROLE_LABEL[m.role]}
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
                                    aria-label={`Remove ${m.username}`}>
                                    <Trash2 size={15} />
                                  </Button>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </ModalSection>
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
                    <SettingsPanel id="audit">
                      <AuditLogSection tenantId={id} />
                    </SettingsPanel>
                  )}

                  {/* ============================= DANGER ============================= */}
                  <SettingsPanel id="danger">
                    <ModalSection title="Leave this workspace">
                      <p className="-mt-2 text-xs leading-relaxed text-default-500">
                        {isLastAdmin
                          ? "You're the last admin — promote someone else first."
                          : "You'll lose access to this workspace's resources."}
                      </p>
                      <Button
                        variant="danger-soft"
                        size="sm"
                        className="self-start font-medium"
                        startContent={<LogOut size={14} />}
                        isDisabled={isLastAdmin}
                        onPress={() => setConfirmLeave(true)}>
                        Leave tenant
                      </Button>
                    </ModalSection>

                    {isAdmin && (
                      <ModalSection title="Convert to personal">
                        <p className="-mt-2 text-xs leading-relaxed text-default-500">
                          Moves all data into your personal workspace and
                          dissolves the tenant. Requires an empty personal
                          workspace.
                        </p>
                        <Button
                          variant="danger-soft"
                          size="sm"
                          className="self-start font-medium"
                          startContent={<UserMinus size={14} />}
                          isLoading={convertMutation.isPending}
                          onPress={() => setConfirmConvert(true)}>
                          Convert to personal
                        </Button>
                      </ModalSection>
                    )}

                    {isAdmin && (
                      <ModalSection title="Delete this workspace">
                        <p className="-mt-2 text-xs leading-relaxed text-default-500">
                          Permanently removes the tenant and every resource in
                          it.
                        </p>
                        <Button
                          variant="danger"
                          size="sm"
                          className="self-start font-medium"
                          startContent={<Trash2 size={14} />}
                          onPress={() => setConfirmDelete(true)}>
                          Delete tenant
                        </Button>
                      </ModalSection>
                    )}
                  </SettingsPanel>
                </SettingsTabs>
              )}
            </ModalBody>

            <ModalFooter className="pt-3">
              <Button variant="outline" size="sm" onPress={close}>
                Done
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
            title={`Leave ${tenant.name}?`}
            description="You'll need to be re-invited to regain access to this workspace."
            confirmLabel="Leave tenant"
            cancelLabel="Cancel"
            variant="danger"
            icon={<LogOut size={18} strokeWidth={2} />}
            isLoading={leaveMutation.isPending}
          />

          <ConfirmDialog
            isOpen={confirmDelete}
            onClose={() => setConfirmDelete(false)}
            onConfirm={() => deleteMutation.mutate()}
            title={`Delete ${tenant.name}?`}
            description={
              <>
                This permanently deletes the tenant and{" "}
                <span className="font-medium text-foreground">
                  every site, network, host and other resource
                </span>{" "}
                inside it. This cannot be undone.
              </>
            }
            confirmLabel="Delete tenant"
            cancelLabel="Cancel"
            variant="danger"
            icon={<Trash2 size={18} strokeWidth={2} />}
            isLoading={deleteMutation.isPending}
          />

          <ConfirmDialog
            isOpen={confirmConvert}
            onClose={() => setConfirmConvert(false)}
            onConfirm={() => convertMutation.mutate()}
            title={`Convert ${tenant.name} to personal?`}
            description={
              <>
                All of this tenant's data moves into{" "}
                <span className="font-medium text-foreground">
                  your personal workspace
                </span>
                , then the tenant is dissolved:{" "}
                <span className="font-medium text-foreground">
                  every other member is removed and all service-account
                  tokens are deleted
                </span>
                . Your personal workspace must be empty first. This cannot be
                undone.
              </>
            }
            confirmLabel="Convert to personal"
            cancelLabel="Cancel"
            variant="danger"
            icon={<UserMinus size={18} strokeWidth={2} />}
            isLoading={convertMutation.isPending}
          />
        </>
      )}
    </>
  );
}
