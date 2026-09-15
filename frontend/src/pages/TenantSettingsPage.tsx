import { useEffect, useMemo, useState } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import {
  Button,
  Input,
  Textarea,
  Select,
  SelectItem,
  Spinner,
} from "@heroui/react";
import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Building2,
  LogOut,
  Trash2,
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
import { ApiError } from "@/api/client";
import { useAuth } from "@/auth/AuthContext";
import { useTenant } from "@/auth/TenantContext";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { EmptyState } from "@/components/common/EmptyState";
import { UserAvatar } from "@/components/common/UserAvatar";
import { TenantTokensSection } from "@/components/tenants/TenantTokensSection";
import { TenantBackupSection } from "@/components/tenants/TenantBackupSection";
import { AuditLogSection } from "@/components/tenants/AuditLogSection";
import { convertTenantToPersonal } from "@/api/endpoints/workspace";

const ROLE_LABEL: Record<TenantRole, string> = {
  admin: "Admin",
  manager: "Manager",
  viewer: "Viewer",
};

const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1 mb-1.5";

const inputClassNames = {
  inputWrapper:
    "bg-foreground/[0.03] border-foreground/[0.08] data-[hover=true]:border-foreground/[0.15] group-data-[focus=true]:border-primary/70 group-data-[focus=true]:bg-foreground/[0.05] data-[focus-visible=true]:!ring-0 data-[focus-visible=true]:!ring-offset-0 shadow-none",
  input: "text-sm placeholder:text-default-500",
};

export function TenantSettingsPage() {
  const { tenantId = "" } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { tenants, refreshTenants, setActiveTenant } = useTenant();

  // My role in this tenant comes from the membership list already loaded by
  // TenantContext — no extra request. If it's not there, I'm not a member.
  const myRole = useMemo(
    () => tenants.find((t) => t.id === tenantId)?.role ?? null,
    [tenants, tenantId],
  );
  const isAdmin = myRole === "admin";

  // Latest backend error from a member/tenant mutation, surfaced in a banner
  // (404 user-not-found, 409 already-member, 409 last-admin, 403 …).
  const [actionError, setActionError] = useState<string | null>(null);
  const onMutationError = (err: unknown) =>
    setActionError(
      err instanceof ApiError ? err.message : "Something went wrong",
    );

  const tenantQuery = useQuery({
    queryKey: ["tenant", tenantId],
    queryFn: () => getTenant(tenantId),
    enabled: !!tenantId,
  });

  const membersQuery = useQuery({
    queryKey: ["tenant", tenantId, "members"],
    queryFn: () => listTenantMembers(tenantId),
    enabled: !!tenantId,
  });

  const members = membersQuery.data ?? [];
  const adminCount = members.filter((m) => m.role === "admin").length;
  const isLastAdmin = isAdmin && adminCount <= 1;

  // ---- tenant name/description inline edit (admin only) ----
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
    if (tenantQuery.data) {
      reset({
        name: tenantQuery.data.name,
        description: tenantQuery.data.description ?? "",
      });
    }
  }, [tenantQuery.data, reset]);

  const updateMutation = useMutation({
    mutationFn: (input: TenantUpdate) => updateTenant(tenantId, input),
    onSuccess: async () => {
      setActionError(null);
      queryClient.invalidateQueries({ queryKey: ["tenant", tenantId] });
      await refreshTenants();
    },
    onError: onMutationError,
  });

  // ---- add member (admin only) ----
  const addForm = useForm<MemberAdd>({
    resolver: zodResolver(MemberAddSchema),
    defaultValues: { identifier: "", role: "viewer" },
  });

  const addMutation = useMutation({
    mutationFn: (input: MemberAdd) => addTenantMember(tenantId, input),
    onSuccess: () => {
      setActionError(null);
      addForm.reset({ identifier: "", role: "viewer" });
      queryClient.invalidateQueries({
        queryKey: ["tenant", tenantId, "members"],
      });
    },
    onError: onMutationError,
  });

  // ---- per-member role change / remove (admin only) ----
  const roleMutation = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: TenantRole }) =>
      updateTenantMemberRole(tenantId, userId, role),
    onSuccess: () => {
      setActionError(null);
      queryClient.invalidateQueries({
        queryKey: ["tenant", tenantId, "members"],
      });
    },
    onError: onMutationError,
  });

  const removeMutation = useMutation({
    mutationFn: (userId: string) => removeTenantMember(tenantId, userId),
    onSuccess: () => {
      setActionError(null);
      queryClient.invalidateQueries({
        queryKey: ["tenant", tenantId, "members"],
      });
    },
    onError: onMutationError,
  });

  // ---- leave / delete (post-action: drop the tenant + go Personal) ----
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmConvert, setConfirmConvert] = useState(false);
  const [removingUserId, setRemovingUserId] = useState<string | null>(null);

  const leaveMutation = useMutation({
    mutationFn: () => removeTenantMember(tenantId, user!.id),
    onSuccess: async () => {
      setConfirmLeave(false);
      await refreshTenants();
      setActiveTenant(null);
      navigate("/sites");
    },
    onError: (err) => {
      setConfirmLeave(false);
      onMutationError(err);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => deleteTenant(tenantId),
    onSuccess: async () => {
      setConfirmDelete(false);
      await refreshTenants();
      setActiveTenant(null);
      navigate("/sites");
    },
    onError: (err) => {
      setConfirmDelete(false);
      onMutationError(err);
    },
  });

  // ---- convert tenant -> personal (admin-only) ----
  const convertMutation = useMutation({
    mutationFn: () => convertTenantToPersonal(tenantId),
    onSuccess: async () => {
      setConfirmConvert(false);
      await refreshTenants();
      setActiveTenant(null); // land in Personal, where the data now lives
      queryClient.invalidateQueries();
      navigate("/sites");
    },
    onError: (err) => {
      setConfirmConvert(false);
      onMutationError(err); // 409 "Empty your personal workspace…" surfaces here
    },
  });

  if (tenantQuery.isLoading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner color="primary" size="lg" />
      </div>
    );
  }

  if (tenantQuery.isError) {
    return (
      <EmptyState
        icon={<Building2 size={24} />}
        title="Couldn't load this tenant"
        description={
          (tenantQuery.error as Error).message ||
          "You may not be a member of this workspace."
        }
        action={{ label: "Back to Sites", onClick: () => navigate("/sites") }}
      />
    );
  }

  const tenant = tenantQuery.data!;

  return (
<div className="animate-fade-in pb-12 w-full max-w-6xl mx-auto">
      <header className="flex flex-col gap-5 pb-6 sm:pb-8">
        <Link
          to="/sites"
          className="inline-flex items-center gap-1.5 text-[11px] uppercase tracking-[0.18em] text-default-400 hover:text-foreground transition-colors w-fit"
        >
          <ArrowLeft size={12} />
          Back
        </Link>
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-primary text-white shrink-0 shadow-xs shadow-primary/40">
            <Building2 size={18} strokeWidth={2} />
          </span>
          <div className="min-w-0">
            <p className="text-[10px] uppercase tracking-[0.22em] text-primary-300 font-medium mb-1">
              Tenant settings
            </p>
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight leading-tight break-words">
              {tenant.name}
            </h1>
            <p className="text-sm text-default-500 mt-1">
              Your role:{" "}
              <span className="text-foreground font-medium">
                {myRole ? ROLE_LABEL[myRole] : "—"}
              </span>
            </p>
          </div>
        </div>
      </header>

      {actionError && (
        <div className="mb-6 rounded-xl bg-danger/10 border border-danger/20 px-4 py-3 text-sm text-danger flex items-start justify-between gap-3">
          <span>{actionError}</span>
          <button
            type="button"
            className="text-danger/70 hover:text-danger text-xs uppercase tracking-wider shrink-0"
            onClick={() => setActionError(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Settings groups laid out in two columns on wide screens so the page
          uses the available horizontal space; collapses to one column below
          xl. Wide, table-like sections (Audit log) and the Danger zone span
          the full width. */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 items-start">
        {/* ---- Details (inline edit, admin only) ---- */}
        <section className="rounded-2xl bg-content1/40 border border-foreground/[0.06] p-5 sm:p-6">
        <h2 className="text-sm font-semibold tracking-tight mb-4">Details</h2>
        {isAdmin ? (
          <form
            onSubmit={handleSubmit((data) => updateMutation.mutate(data))}
            className="space-y-5"
          >
            <div>
              <label htmlFor="tenant-name" className={fieldLabel}>
                Name
              </label>
              <Controller
                control={control}
                name="name"
                render={({ field }) => (
                  <Input
                    {...field}
                    id="tenant-name"
                    aria-label="Name"
                    variant="bordered"
                    radius="md"
                    isInvalid={!!errors.name}
                    errorMessage={errors.name?.message}
                    classNames={inputClassNames}
                  />
                )}
              />
            </div>
            <div>
              <label htmlFor="tenant-description" className={fieldLabel}>
                Description{" "}
                <span className="text-default-500 normal-case tracking-normal">
                  (optional)
                </span>
              </label>
              <Controller
                control={control}
                name="description"
                render={({ field }) => (
                  <Textarea
                    {...field}
                    id="tenant-description"
                    aria-label="Description"
                    value={field.value ?? ""}
                    minRows={2}
                    variant="bordered"
                    radius="md"
                    isInvalid={!!errors.description}
                    errorMessage={errors.description?.message}
                    classNames={inputClassNames}
                  />
                )}
              />
            </div>
            <div className="flex justify-end">
              <Button
                type="submit"
                color="primary"
                className="!rounded-2xl font-medium"
                isDisabled={!isDirty}
                isLoading={updateMutation.isPending}
              >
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
      </section>

      {/* ---- Members ---- */}
      <section className="rounded-2xl bg-content1/40 border border-foreground/[0.06] p-5 sm:p-6">
        <div className="flex items-center gap-2 mb-4">
          <Users size={16} className="text-primary" />
          <h2 className="text-sm font-semibold tracking-tight">
            Members{" "}
            <span className="text-default-400 font-mono">
              {members.length > 0 ? members.length : ""}
            </span>
          </h2>
        </div>

        {/* Add member (admin only) */}
        {isAdmin && (
          <form
            onSubmit={addForm.handleSubmit((data) => addMutation.mutate(data))}
            className="mb-5"
          >
            {/* Input, role and button share one top-aligned row. The
                validation message lives in a fixed-height slot BELOW the row
                (not inside the input), so an error never stretches the
                controls or shifts the layout. */}
            <div className="flex flex-col sm:flex-row sm:items-start gap-2">
              <Controller
                control={addForm.control}
                name="identifier"
                render={({ field }) => (
                  <Input
                    {...field}
                    aria-label="Username or email"
                    placeholder="Username or email"
                    variant="bordered"
                    radius="md"
                    className="flex-1"
                    // Red border only — message is rendered in the slot below
                    // to keep the row height stable.
                    isInvalid={!!addForm.formState.errors.identifier}
                    classNames={inputClassNames}
                  />
                )}
              />
              <Controller
                control={addForm.control}
                name="role"
                render={({ field }) => (
                  <Select
                    aria-label="Role"
                    variant="bordered"
                    radius="md"
                    className="sm:w-40 sm:shrink-0"
                    selectedKeys={[field.value]}
                    onChange={(e) => field.onChange(e.target.value)}
                    disallowEmptySelection
                  >
                    {TENANT_ROLES.map((r) => (
                      <SelectItem key={r}>{ROLE_LABEL[r]}</SelectItem>
                    ))}
                  </Select>
                )}
              />
              <Button
                type="submit"
                color="primary"
                className="!rounded-2xl font-medium sm:shrink-0"
                startContent={<UserPlus size={15} />}
                isLoading={addMutation.isPending}
              >
                Add
              </Button>
            </div>
            {/* Reserved height = no layout shift when the error toggles. */}
            <p
              className="min-h-[1.125rem] mt-1.5 pl-1 text-[11px] text-danger"
              role="alert"
              aria-live="polite"
            >
              {addForm.formState.errors.identifier?.message ?? ""}
            </p>
          </form>
        )}

        {membersQuery.isLoading ? (
          <div className="flex items-center justify-center py-10">
            <Spinner color="primary" size="md" />
          </div>
        ) : (
          <ul className="divide-y divide-foreground/[0.06]">
            {members.map((m) => {
              const isMe = m.user_id === user?.id;
              const isOnlyAdmin = m.role === "admin" && adminCount <= 1;
              return (
                <li
                  key={m.user_id}
                  className="flex items-center gap-3 py-3 first:pt-0"
                >
                  <UserAvatar
                    avatarBase64={m.avatar_base64}
                    gravatarUrl={m.gravatar_url}
                    name={m.full_name ?? m.username}
                    size="sm"
                  />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate">
                      {m.full_name ?? m.username}
                      {isMe && (
                        <span className="text-default-400 font-normal">
                          {" "}
                          (you)
                        </span>
                      )}
                    </p>
                    <p className="text-[11px] text-default-500 truncate font-mono">
                      @{m.username}
                      {m.email ? ` · ${m.email}` : ""}
                    </p>
                  </div>

                  {isAdmin ? (
                    <Select
                      aria-label={`Role for ${m.username}`}
                      size="sm"
                      variant="bordered"
                      radius="md"
                      className="w-32 shrink-0"
                      selectedKeys={[m.role]}
                      disallowEmptySelection
                      // Guard the last admin in the UI too; backend 409s anyway.
                      isDisabled={isOnlyAdmin || roleMutation.isPending}
                      onChange={(e) => {
                        const role = e.target.value as TenantRole;
                        if (role && role !== m.role) {
                          roleMutation.mutate({ userId: m.user_id, role });
                        }
                      }}
                    >
                      {TENANT_ROLES.map((r) => (
                        <SelectItem key={r}>{ROLE_LABEL[r]}</SelectItem>
                      ))}
                    </Select>
                  ) : (
                    <span className="text-xs text-default-500 shrink-0 w-32 text-right pr-1">
                      {ROLE_LABEL[m.role]}
                    </span>
                  )}

                  {isAdmin && !isMe && (
                    <Button
                      isIconOnly
                      size="sm"
                      variant="light"
                      color="danger"
                      className="!rounded-full shrink-0"
                      isDisabled={isOnlyAdmin}
                      isLoading={
                        removeMutation.isPending &&
                        removingUserId === m.user_id
                      }
                      onPress={() => {
                        setRemovingUserId(m.user_id);
                        removeMutation.mutate(m.user_id);
                      }}
                      aria-label={`Remove ${m.username}`}
                    >
                      <Trash2 size={15} />
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* ---- Service accounts / API tokens (admin only) ---- */}
      {isAdmin && (
        <TenantTokensSection tenantId={tenantId} onError={onMutationError} />
      )}

      {/* ---- Backup & restore (admin only) ---- */}
      {isAdmin && (
        <TenantBackupSection
          tenantId={tenantId}
          tenantName={tenant.name}
          onError={onMutationError}
        />
      )}

      {/* ---- Audit log (admin only) — full width for the event table ---- */}
      {isAdmin && (
        <div className="xl:col-span-2">
          <AuditLogSection tenantId={tenantId} />
        </div>
      )}

      {/* ---- Danger zone ---- */}
      <section className="xl:col-span-2 rounded-2xl bg-danger/[0.04] border border-danger/15 p-5 sm:p-6">
        <h2 className="text-sm font-semibold tracking-tight text-danger mb-1">
          Danger zone
        </h2>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mt-4">
          <div>
            <p className="text-sm font-medium">Leave this tenant</p>
            <p className="text-xs text-default-500 mt-0.5">
              {isLastAdmin
                ? "You're the last admin — promote someone else first."
                : "You'll lose access to this workspace's resources."}
            </p>
          </div>
          <Button
            variant="flat"
            color="danger"
            className="!rounded-2xl shrink-0"
            startContent={<LogOut size={15} />}
            isDisabled={isLastAdmin}
            onPress={() => setConfirmLeave(true)}
          >
            Leave tenant
          </Button>
        </div>

        {isAdmin && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mt-5 pt-5 border-t border-danger/10">
            <div>
              <p className="text-sm font-medium">Convert to personal workspace</p>
              <p className="text-xs text-default-500 mt-0.5">
                Moves all data into your personal workspace and dissolves the
                tenant. Requires an empty personal workspace.
              </p>
            </div>
            <Button
              variant="flat"
              color="danger"
              className="!rounded-2xl shrink-0 font-medium"
              startContent={<UserMinus size={15} />}
              isLoading={convertMutation.isPending}
              onPress={() => setConfirmConvert(true)}
            >
              Convert to personal
            </Button>
          </div>
        )}

        {isAdmin && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mt-5 pt-5 border-t border-danger/10">
            <div>
              <p className="text-sm font-medium">Delete this tenant</p>
              <p className="text-xs text-default-500 mt-0.5">
                Permanently removes the tenant and every resource in it.
              </p>
            </div>
            <Button
              color="danger"
              className="!rounded-2xl shrink-0 font-medium"
              startContent={<Trash2 size={15} />}
              onPress={() => setConfirmDelete(true)}
            >
              Delete tenant
            </Button>
          </div>
        )}
      </section>
      </div>

      <ConfirmDialog
        isOpen={confirmLeave}
        onClose={() => setConfirmLeave(false)}
        onConfirm={() => leaveMutation.mutate()}
        title={`Leave "${tenant.name}"?`}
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
        title={`Delete "${tenant.name}"?`}
        description={
          <>
            This permanently deletes the tenant and{" "}
            <span className="text-foreground font-medium">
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
        title={`Convert "${tenant.name}" to personal?`}
        description={
          <>
            All of this tenant's data moves into{" "}
            <span className="text-foreground font-medium">
              your personal workspace
            </span>
            , then the tenant is dissolved:{" "}
            <span className="text-foreground font-medium">
              every other member is removed and all service-account tokens are
              deleted
            </span>
            . Your personal workspace must be empty first. This cannot be undone.
          </>
        }
        confirmLabel="Convert to personal"
        cancelLabel="Cancel"
        variant="danger"
        icon={<UserMinus size={18} strokeWidth={2} />}
        isLoading={convertMutation.isPending}
      />
    </div>
  );
}
