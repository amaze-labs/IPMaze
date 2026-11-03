import { type ReactNode, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Chip, Popover, Pressable } from "@heroui/react";
import { HexColorInput, HexColorPicker } from "react-colorful";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Building2,
  Check,
  Database,
  Download,
  Eye,
  EyeOff,
  Key,
  LogOut,
  Monitor,
  Moon,
  Palette,
  RotateCw,
  ShieldCheck,
  Sun,
  Trash2,
  Upload,
  User as UserIcon,
} from "lucide-react";

import { useAuth } from "@/auth/AuthContext";
import { useTenant } from "@/auth/TenantContext";
import {
  changePassword,
  getApiToken,
  resetApiToken,
  revokeApiToken,
  updateUser,
} from "@/api/endpoints/users";
import { getPasswordPolicy } from "@/api/endpoints/auth";
import { allOk, checkPassword, type PolicyCheck } from "@/auth/passwordPolicy";
import { exportAll, importAll } from "@/api/endpoints/transfer";
import { deletePersonalWorkspace } from "@/api/endpoints/workspace";
import { ConvertToTenantModal } from "@/components/layout/ConvertToTenantModal";
import { MfaSection } from "@/components/settings/MfaSection";
import {
  type SettingsTab,
  SettingsPanel,
  SettingsTabs,
  settingsModalClassName,
} from "@/components/settings/SettingsTabs";
import { PasswordChecklist } from "@/components/auth/PasswordChecklist";
import { ApiError } from "@/api/client";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { CopyableValue } from "@/components/common/CopyableValue";
import {
  ACCENT_PRESETS,
  type ThemePreference,
  useTheme,
} from "@/theme/ThemeContext";
import { Segmented } from "@/components/common/Segmented";
import { fileToResizedAvatar, profileAvatarSrc } from "@/lib/avatar";
import { getInitials } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import {
  SelectInput,
  SelectItem,
  TextInput,
  ToggleSwitch,
  fieldLabel,
} from "@/components/ui/fields";
import {
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalSection,
} from "@/components/ui/Modal";
import { Tooltip } from "@/components/ui/Tooltip";

/** The API token while hidden: its length is not a secret worth keeping. */
const TOKEN_MASK = "•".repeat(24);

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

// Each tab is a column of hairline boxes (ModalSection): the eyebrow is the
// box's heading only, field labels are the shared `fieldLabel`. Security
// (password + two-factor) exists only for local accounts: in OIDC mode the
// IdP owns both.
const TABS: readonly SettingsTab[] = [
  { id: "profile", label: "Profile", icon: UserIcon },
  { id: "security", label: "Security", icon: ShieldCheck },
  { id: "api-token", label: "API token", icon: Key },
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "data", label: "Data", icon: Database },
];

const WORKSPACE_ROLE_LABEL: Record<string, string> = {
  admin: "Admin",
  manager: "Manager",
  viewer: "Viewer",
};

export function SettingsModal({
  isOpen,
  onClose,
}: SettingsModalProps) {
  const { user, refresh, logout, config } = useAuth();
  const { tenants, activeTenantId, personalHidden, setActiveTenant } =
    useTenant();
  const { accent, setAccent, isDark, preference, setPreference } = useTheme();
  // In OIDC mode the IdP always owns passwords, and may also own
  // username / display name / email / avatar based on backend policy.
  const showPasswordSection = config?.mode !== "oidc";
  const profileManagedByOrganization =
    config?.mode === "oidc"
      ? config.oidc?.profile_editing_enabled === false
      : false;
  const profileEditingAllowed = !profileManagedByOrganization;
  const showManagedProfileNotice = profileManagedByOrganization;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const managedSettingTooltip = "This setting is managed by your organization";

  const withManagedTooltip = (content: ReactNode) => {
    if (!profileManagedByOrganization) {
      return content;
    }
    return (
      <Tooltip content={managedSettingTooltip} placement="top" className="block">
        <div className="block cursor-not-allowed">{content}</div>
      </Tooltip>
    );
  };

  // Active tab
  const [selectedTab, setSelectedTab] = useState<string>("profile");

  // Account state
  const [username, setUsername] = useState(user?.username ?? "");
  const [fullName, setFullName] = useState(user?.full_name ?? "");
  const [email, setEmail] = useState(user?.email ?? "");
  // #306: moving the email (where password recovery goes) asks for the
  // current password; an OIDC account has none, its IdP owns the sign-in.
  const [emailPassword, setEmailPassword] = useState("");
  const [accountError, setAccountError] = useState<string | null>(null);
  // Brief flash on the button after a successful save (1.5s) — replaces
  // the old persistent green banner.
  const [accountSaved, setAccountSaved] = useState(false);
  // Default-workspace save error (e.g. 422 if membership was revoked).
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);

  // Avatar state. The file input is owned by this section and used both
  // for first-upload and "Replace" — the input reset (`e.target.value =
  // ""`) in onAvatarChange lets the user re-pick the same file.
  const fileInputAvatarRef = useRef<HTMLInputElement | null>(null);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const avatarImageSrc = profileAvatarSrc(
    user?.avatar_base64,
    user?.gravatar_url,
  );

  // Password state
  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordSaved, setPasswordSaved] = useState(false);

  // Data (export / import) state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<{
    sites: number;
    wifis: number;
    labels: number;
    clusters: number;
    networks: number;
    hosts: number;
    interfaces: number;
    vips: number;
    warnings: string[];
  } | null>(null);
  // Parsed-but-not-yet-confirmed import doc.
  const [pendingImport, setPendingImport] = useState<unknown>(null);
  // Delete-personal-workspace confirm + brief success flash.
  const [showDeletePersonalConfirm, setShowDeletePersonalConfirm] =
    useState(false);
  const [personalDeleted, setPersonalDeleted] = useState(false);
  // Convert-personal-to-tenant modal.
  const [showConvertToTenant, setShowConvertToTenant] = useState(false);

  // API token state
  const [showToken, setShowToken] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [showResetTokenConfirm, setShowResetTokenConfirm] = useState(false);
  const [showRevokeTokenConfirm, setShowRevokeTokenConfirm] = useState(false);

  // Reset every transient piece of state when the modal opens.
  useEffect(() => {
    if (isOpen && user) {
      setSelectedTab("profile");
      setUsername(user.username);
      setFullName(user.full_name ?? "");
      setEmail(user.email ?? "");
      setEmailPassword("");
      setAccountError(null);
      setAccountSaved(false);
      setWorkspaceError(null);
      setAvatarError(null);
      setOldPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordError(null);
      setPasswordSaved(false);
      setDataError(null);
      setImportResult(null);
      setPendingImport(null);
      setShowDeletePersonalConfirm(false);
      setPersonalDeleted(false);
      setShowConvertToTenant(false);
      setShowToken(false);
      setTokenError(null);
      setShowResetTokenConfirm(false);
      setShowRevokeTokenConfirm(false);
    }
    // On open only: a refresh() of the user (below, and after a Data
    // action) must not wipe a result line that is still on screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, user?.id]);

  // `personal_workspace_empty` (#294) changes with the data, not with the
  // user: read it fresh each time Settings opens.
  useEffect(() => {
    if (isOpen) void refresh();
  }, [isOpen, refresh]);

  // ---- API token (load + reset + revoke) -----------------------------
  const tokenQuery = useQuery({
    queryKey: ["api-token"],
    queryFn: getApiToken,
    enabled: isOpen,
    staleTime: 0,
  });

  const resetTokenMutation = useMutation({
    meta: { errorToast: false }, // shown under its own section (#287)
    mutationFn: resetApiToken,
    onSuccess: (data) => {
      setTokenError(null);
      // Surface the new value in cleartext so the user can copy
      // immediately without another reveal click.
      setShowToken(true);
      setShowResetTokenConfirm(false);
      queryClient.setQueryData(["api-token"], data);
    },
    onError: (err) => {
      setTokenError(err instanceof Error ? err.message : "Token reset failed.");
    },
  });

  const revokeTokenMutation = useMutation({
    meta: { errorToast: false }, // shown under its own section (#287)
    mutationFn: revokeApiToken,
    onSuccess: () => {
      setTokenError(null);
      setShowToken(false);
      setShowRevokeTokenConfirm(false);
      queryClient.setQueryData(["api-token"], { token: null });
    },
    onError: (err) => {
      setTokenError(
        err instanceof Error ? err.message : "Token revoke failed.",
      );
    },
  });

  // ---- Account update ------------------------------------------------
  const accountMutation = useMutation({
    meta: { errorToast: false }, // shown under its own section (#287)
    mutationFn: async () => {
      if (!user || !profileEditingAllowed) return;
      const updates: {
        username?: string;
        full_name?: string | null;
        email?: string | null;
        current_password?: string;
      } = {};
      const trimmedUsername = username.trim();
      const trimmedName = fullName.trim();
      const trimmedEmail = email.trim();
      if (trimmedUsername !== user.username) updates.username = trimmedUsername;
      if (trimmedName !== (user.full_name ?? "")) {
        updates.full_name = trimmedName === "" ? null : trimmedName;
      }
      if (trimmedEmail !== (user.email ?? "")) {
        updates.email = trimmedEmail === "" ? null : trimmedEmail;
        if (emailNeedsPassword) updates.current_password = emailPassword;
      }
      if (Object.keys(updates).length === 0) {
        return;
      }
      await updateUser(user.id, updates);
    },
    onSuccess: async () => {
      await refresh();
      setAccountError(null);
      setEmailPassword("");
      setAccountSaved(true);
      setTimeout(() => setAccountSaved(false), 1500);
    },
    onError: (err) => {
      setAccountSaved(false);
      if (err instanceof ApiError && err.status === 409) {
        setAccountError("Username already taken.");
      } else if (err instanceof ApiError && err.status === 422) {
        setAccountError("Enter a valid email address.");
      } else if (err instanceof ApiError && err.status === 403) {
        // The server says which: managed by the IdP, or the current
        // password missing / wrong (#306).
        setAccountError(err.message || managedSettingTooltip);
      } else {
        setAccountError(err instanceof Error ? err.message : "Update failed.");
      }
    },
  });

  // ---- Default workspace --------------------------------------------
  // Saves immediately on selection. `null` = Personal. refresh() pulls the
  // new value into AuthContext; the scope only actually switches on the next
  // login/reload (TenantContext reads default_tenant_id during reconcile).
  const defaultWorkspaceMutation = useMutation({
    meta: { errorToast: false }, // shown under its own section (#287)
    mutationFn: async (value: string | null) => {
      if (!user) return;
      await updateUser(user.id, { default_tenant_id: value });
    },
    onSuccess: async () => {
      await refresh();
      setWorkspaceError(null);
    },
    onError: (err) => {
      setWorkspaceError(
        err instanceof ApiError && err.status === 422
          ? "You're no longer a member of that workspace."
          : err instanceof Error
            ? err.message
            : "Update failed.",
      );
    },
  });

  // The currently-selected key for the Select. A stale default (membership
  // revoked) isn't in `tenants`, so it gracefully shows "Personal" — or,
  // while Personal is hidden, the first tenant, where reconcile lands.
  const defaultTenant =
    user?.default_tenant_id &&
    tenants.some((t) => t.id === user.default_tenant_id)
      ? user.default_tenant_id
      : null;
  const defaultWorkspaceKey =
    defaultTenant ?? (personalHidden ? tenants[0]?.id : null) ?? "personal";

  // ---- Show / hide Personal (#294) -----------------------------------
  // Hiding needs an empty Personal and a tenant as the default: the PUT
  // carries the current default tenant, else the first one. Unlike the
  // default, it takes effect now — sitting in Personal, move to that tenant.
  const personalEmpty = user?.personal_workspace_empty ?? true;
  const hideBlocked =
    tenants.length === 0
      ? "Join or create a tenant first."
      : !personalEmpty
        ? "Your personal workspace holds data. Empty it first."
        : null;
  const personalVisibilityMutation = useMutation({
    meta: { errorToast: false }, // shown under its own section (#287)
    mutationFn: async (hide: boolean) => {
      if (!user) return null;
      if (!hide) {
        await updateUser(user.id, { hide_personal_workspace: false });
        return null;
      }
      const target = defaultTenant ?? tenants[0]?.id ?? null;
      await updateUser(user.id, {
        hide_personal_workspace: true,
        default_tenant_id: target,
      });
      return target;
    },
    onSuccess: async (target) => {
      await refresh();
      setWorkspaceError(null);
      if (target && activeTenantId === null) setActiveTenant(target);
    },
    onError: (err) => {
      setWorkspaceError(
        err instanceof ApiError && err.status === 409
          ? "Your personal workspace holds data. Empty it first."
          : err instanceof Error
            ? err.message
            : "Update failed.",
      );
    },
  });

  // ---- Avatar (upload / remove) --------------------------------------
  // Updates run as a one-off PUT on /api/users/{id} with the resized
  // base64 (or null to clear). refresh() pulls the new value into
  // AuthContext so Sidebar and Settings re-render together.
  const avatarMutation = useMutation({
    meta: { errorToast: false }, // shown under its own section (#287)
    mutationFn: async (next: string | null) => {
      if (!user || !profileEditingAllowed) return;
      await updateUser(user.id, { avatar_base64: next });
    },
    onSuccess: () => refresh(),
    onError: (err) => {
      if (err instanceof ApiError && err.status === 403) {
        setAvatarError(managedSettingTooltip);
      } else {
        setAvatarError(
          err instanceof Error ? err.message : "Avatar update failed.",
        );
      }
    },
  });

  const onAvatarChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setAvatarError(null);
    const file = e.target.files?.[0];
    // Reset so re-picking the same file fires onChange again.
    e.target.value = "";
    if (!file) return;
    if (!profileEditingAllowed) return;
    if (!file.type.startsWith("image/")) {
      setAvatarError("Pick an image file.");
      return;
    }
    // 5 MB is a generous pre-resize ceiling — the canvas pipeline
    // would otherwise allocate a huge ImageData buffer on big images.
    if (file.size > 5 * 1024 * 1024) {
      setAvatarError("Image too large (max 5 MB before resize).");
      return;
    }
    try {
      const base64 = await fileToResizedAvatar(file);
      avatarMutation.mutate(base64);
    } catch {
      setAvatarError("Could not process the image.");
    }
  };

  // ---- Password policy ------------------------------------------------
  const policyQuery = useQuery({
    queryKey: ["password-policy"],
    queryFn: getPasswordPolicy,
    enabled: showPasswordSection,
    staleTime: 5 * 60 * 1000,
  });
  const policyChecks = policyQuery.data
    ? checkPassword(newPassword, policyQuery.data)
    : [];
  const policySatisfied = !policyQuery.data || allOk(policyChecks);

  // The confirm field gates the submit too, but the checklist above only
  // mirrors the BACKEND policy (length-only, per NIST), so an empty or
  // mismatched confirm left the button grey with nothing on screen saying
  // why. Surface it twice: as a checklist row, and as a one-line reason
  // next to the button that covers every condition the gate looks at —
  // including the current-password field, which has no row of its own.
  const passwordsMatch =
    confirmPassword.length > 0 && newPassword === confirmPassword;
  // The match row appears once the confirm field has input: before that
  // it would read as a failure the user hasn't had a chance to make.
  const passwordChecks: PolicyCheck[] = [
    ...policyChecks,
    ...(confirmPassword.length > 0
      ? [{ label: "Passwords match", ok: passwordsMatch }]
      : []),
  ];
  const passwordBlocker = !oldPassword
    ? "Enter your current password"
    : !newPassword || !confirmPassword
      ? "Fill in the new password twice"
      : !policySatisfied
        ? "The new password doesn't meet the requirements"
        : !passwordsMatch
          ? "The new passwords don't match"
          : null;

  // ---- Password change -----------------------------------------------
  const passwordMutation = useMutation({
    meta: { errorToast: false }, // shown under its own section (#287)
    mutationFn: async () => {
      await changePassword({
        old_password: oldPassword,
        new_password: newPassword,
      });
    },
    onSuccess: () => {
      setPasswordError(null);
      setPasswordSaved(true);
      setOldPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setTimeout(() => setPasswordSaved(false), 1500);
    },
    onError: (err) => {
      setPasswordSaved(false);
      if (err instanceof ApiError && err.status === 401) {
        setPasswordError("Old password is incorrect.");
      } else if (err instanceof ApiError && err.status === 400) {
        // Policy rejection: backend returns
        // {detail: {message, errors: [...]}}
        const inner = (err.detail as { detail?: unknown } | undefined)?.detail;
        if (
          inner &&
          typeof inner === "object" &&
          Array.isArray((inner as { errors?: unknown }).errors)
        ) {
          setPasswordError((inner as { errors: string[] }).errors.join(". "));
        } else {
          setPasswordError(
            err instanceof Error ? err.message : "Password change failed.",
          );
        }
      } else {
        setPasswordError(
          err instanceof Error ? err.message : "Password change failed.",
        );
      }
    },
  });

  // ---- Export --------------------------------------------------------
  const onExport = async () => {
    setDataError(null);
    setImportResult(null);
    setIsExporting(true);
    try {
      // Personal-only: always export Personal scope regardless of which
      // tenant the user is currently viewing. Tenant backup lives in the
      // tenant settings page (admin-only).
      const doc = await exportAll({ tenant: null });
      const date = new Date().toISOString().slice(0, 10);
      const blob = new Blob([JSON.stringify(doc, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `ipmaze-export-${date}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (err) {
      setDataError(err instanceof Error ? err.message : "Export failed.");
    } finally {
      setIsExporting(false);
    }
  };

  // ---- Import --------------------------------------------------------
  const onFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setDataError(null);
    setImportResult(null);
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed !== "object" || parsed === null) {
        throw new Error("File is not a JSON object.");
      }
      const schema = (parsed as { $schema?: unknown }).$schema;
      if (schema !== "ipmaze-export-v1") {
        throw new Error(
          `Unsupported $schema (expected "ipmaze-export-v1", got "${String(
            schema,
          )}").`,
        );
      }
      setPendingImport(parsed);
    } catch (err) {
      setDataError(
        err instanceof Error ? err.message : "Could not read the file.",
      );
    }
  };

  const importMutation = useMutation({
    meta: { errorToast: false }, // shown under its own section (#287)
    mutationFn: async () => {
      if (!pendingImport) throw new Error("No import staged.");
      // Personal-only — see onExport.
      return importAll(pendingImport, true, { tenant: null });
    },
    onSuccess: (summary) => {
      setImportResult({ ...summary.imported, warnings: summary.warnings ?? [] });
      setPendingImport(null);
      queryClient.invalidateQueries();
      void refresh(); // Personal is no longer empty (#294)
    },
    onError: (err) => {
      setPendingImport(null);
      if (err instanceof ApiError) {
        setDataError(err.message);
      } else if (err instanceof Error) {
        setDataError(err.message);
      } else {
        setDataError("Import failed.");
      }
    },
  });

  // ---- Delete personal workspace ------------------------------------
  const deletePersonalMutation = useMutation({
    meta: { errorToast: false }, // shown under its own section (#287)
    mutationFn: deletePersonalWorkspace,
    onSuccess: () => {
      setShowDeletePersonalConfirm(false);
      setDataError(null);
      setImportResult(null);
      setPersonalDeleted(true);
      setTimeout(() => setPersonalDeleted(false), 2500);
      // Personal data is gone — every cached list/detail is stale.
      queryClient.invalidateQueries();
      void refresh(); // and Personal may now be hidden (#294)
    },
    onError: (err) => {
      setShowDeletePersonalConfirm(false);
      setPersonalDeleted(false);
      setDataError(
        err instanceof Error ? err.message : "Delete failed.",
      );
    },
  });

  const onPasswordSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordError(null);
    if (newPassword.length < 1) {
      setPasswordError("New password is required.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("New passwords don't match.");
      return;
    }
    passwordMutation.mutate();
  };

  const emailChanged = user !== null && email.trim() !== (user.email ?? "");
  const emailNeedsPassword = emailChanged && showPasswordSection;
  const accountChanged =
    user !== null &&
    (username.trim() !== user.username ||
      fullName.trim() !== (user.full_name ?? "") ||
      emailChanged);

  const onSignOut = async () => {
    await logout();
    onClose();
    navigate("/login");
  };

  return (
    <>
      <Modal
        isOpen={isOpen}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        // The editors' width (host, network, site, appliance).
        size="2xl"
        className={settingsModalClassName}
      >
        {(close) => (
          <>
            <ModalHeader title="Settings" />

            <ModalBody className="py-4">
              <SettingsTabs
                label="Settings tabs"
                tabs={TABS.filter(
                  (t) =>
                    (showPasswordSection || t.id !== "security") &&
                    // Data is all about Personal (#294).
                    (!personalHidden || t.id !== "data"),
                )}
                selectedKey={selectedTab}
                onSelectionChange={setSelectedTab}>
                {/* ============================ PROFILE ============================ */}
                <SettingsPanel id="profile">
                  {/* Profile -------------------------------------------- */}
                  <ModalSection title="Profile">

                    {/* Avatar + form fields on one row. The avatar itself
                        is the upload affordance — hover/focus shows an
                        "Upload" overlay + a small × badge (when an avatar
                        exists) to remove. */}
                    <div className="flex items-center gap-4">
                      {withManagedTooltip(
                        <div
                          role="button"
                          tabIndex={profileEditingAllowed ? 0 : -1}
                          aria-label="Change avatar"
                          aria-disabled={!profileEditingAllowed}
                          onClick={() => {
                            if (profileEditingAllowed) {
                              fileInputAvatarRef.current?.click();
                            }
                          }}
                          onKeyDown={(e) => {
                            if (!profileEditingAllowed) return;
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              fileInputAvatarRef.current?.click();
                            }
                          }}
                          className={`relative shrink-0 group outline-none rounded-full focus-visible:ring-2 focus-visible:ring-primary/60 ${
                            profileEditingAllowed
                              ? "cursor-pointer"
                              : "cursor-default opacity-70"
                          }`}
                        >
                          {avatarImageSrc ? (
                            <img
                              src={avatarImageSrc}
                              alt=""
                              className="object-cover w-16 h-16 rounded-full ring-1 ring-foreground/10"
                            />
                          ) : (
                            <div className="flex items-center justify-center w-16 h-16 text-lg font-semibold text-primary-600 rounded-full bg-primary/15 ring-1 ring-inset ring-primary/25">
                              {getInitials(
                                user?.full_name ?? user?.username,
                                "??",
                              )}
                            </div>
                          )}

                          {profileEditingAllowed && (
                            <div className="absolute inset-0 flex items-center justify-center transition-opacity rounded-full opacity-0 pointer-events-none bg-background/70 backdrop-blur-xs group-hover:opacity-100 group-focus-within:opacity-100">
                              <span className="text-[10px] uppercase tracking-[0.18em] font-semibold text-foreground">
                                {avatarMutation.isPending ? "…" : "Upload"}
                              </span>
                            </div>
                          )}

                          {/* Remove badge — only when an avatar is set.
                              stopPropagation so clicking × doesn't open
                              the file picker right after clearing. */}
                          {user?.avatar_base64 && profileEditingAllowed && (
                            <button
                              type="button"
                              aria-label="Remove avatar"
                              onClick={(e) => {
                                e.stopPropagation();
                                avatarMutation.mutate(null);
                              }}
                              className="absolute flex items-center justify-center w-5 h-5 text-xs text-white transition-opacity rounded-full shadow-md opacity-0 -top-1 -right-1 bg-danger group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-danger/90"
                            >
                              ×
                            </button>
                          )}

                          <input
                            ref={fileInputAvatarRef}
                            type="file"
                            accept="image/*"
                            hidden
                            disabled={!profileEditingAllowed}
                            onChange={onAvatarChange}
                          />
                        </div>,
                      )}

                      <div className="grid flex-1 min-w-0 grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label
                            htmlFor="settings-username"
                            className={fieldLabel}>
                            Username
                          </label>
                          {withManagedTooltip(
                            <TextInput
                              id="settings-username"
                              aria-label="Username"
                              value={username}
                              onValueChange={setUsername}
                              isDisabled={!profileEditingAllowed}
                              size="sm"
                              autoCapitalize="off"
                              autoCorrect="off"
                              spellCheck="false"
                            />,
                          )}
                        </div>
                        <div>
                          <label
                            htmlFor="settings-fullname"
                            className={fieldLabel}>
                            Display name
                          </label>
                          {withManagedTooltip(
                            <TextInput
                              id="settings-fullname"
                              aria-label="Display name"
                              value={fullName}
                              onValueChange={setFullName}
                              isDisabled={!profileEditingAllowed}
                              size="sm"
                            />,
                          )}
                        </div>
                        <div className="sm:col-span-2">
                          <label
                            htmlFor="settings-email"
                            className={fieldLabel}>
                            Email
                          </label>
                          {withManagedTooltip(
                            <TextInput
                              id="settings-email"
                              aria-label="Email"
                              type="email"
                              value={email}
                              onValueChange={setEmail}
                              isDisabled={!profileEditingAllowed}
                              size="sm"
                              autoCapitalize="off"
                              autoCorrect="off"
                              spellCheck="false"
                              description="Used for Gravatar when no custom avatar is uploaded."
                            />,
                          )}
                        </div>
                        {emailNeedsPassword && (
                          <div className="sm:col-span-2">
                            <label
                              htmlFor="settings-email-password"
                              className={fieldLabel}>
                              Current password
                            </label>
                            <TextInput
                              id="settings-email-password"
                              aria-label="Current password"
                              type="password"
                              value={emailPassword}
                              onValueChange={setEmailPassword}
                              size="sm"
                              autoComplete="current-password"
                              description="Password recovery goes to this email, so changing it asks for your password."
                            />
                          </div>
                        )}
                      </div>
                    </div>
                    {showManagedProfileNotice && (
                      <p className="text-[11px] text-default-500">
                        This setting is managed by your organization.
                      </p>
                    )}
                    {avatarError && (
                      <p className="text-[11px] text-danger">
                        {avatarError}
                      </p>
                    )}
                    {accountError && (
                      <p className="text-[11px] text-danger">
                        {accountError}
                      </p>
                    )}
                    {profileEditingAllowed && (
                      <div className="flex justify-end">
                        {/* The Profile tab's one primary. */}
                        <Button
                          variant="primary"
                          size="sm"
                          className="font-medium"
                          isLoading={accountMutation.isPending}
                          isDisabled={
                            !accountChanged || (emailNeedsPassword && !emailPassword)
                          }
                          onPress={() => accountMutation.mutate()}
                          startContent={
                            accountSaved ? <Check size={14} /> : undefined
                          }>
                          {accountSaved ? "Saved" : "Save changes"}
                        </Button>
                      </div>
                    )}
                  </ModalSection>

                  {/* Default workspace --------------------------------- */}
                  <ModalSection title="Default workspace">
                    <p className="-mt-2 text-xs leading-relaxed text-default-500">
                      The workspace you land in when you sign in. Changes
                      apply on your next login.
                    </p>
                    <SelectInput
                      aria-label="Default workspace"
                      className="max-w-sm"
                      size="sm"
                      value={defaultWorkspaceKey}
                      isDisabled={
                        defaultWorkspaceMutation.isPending ||
                        personalVisibilityMutation.isPending
                      }
                      onChange={(k) => {
                        if (k == null) return;
                        const v = String(k);
                        const next = v === "personal" ? null : v;
                        if (next === (user?.default_tenant_id ?? null)) return;
                        defaultWorkspaceMutation.mutate(next);
                      }}>
                      {personalHidden ? null : (
                        <SelectItem id="personal" textValue="Personal">
                          Personal
                        </SelectItem>
                      )}
                      {tenants.map((t) => (
                        <SelectItem
                          key={t.id}
                          id={t.id}
                          textValue={t.name}
                          endContent={
                            <Chip
                              size="sm"
                              variant="soft"
                              color={t.role === "viewer" ? "default" : "accent"}
                              className="rounded-full">
                              <Chip.Label className="text-[10px] font-medium">
                                {WORKSPACE_ROLE_LABEL[t.role] ?? t.role}
                              </Chip.Label>
                            </Chip>
                          }>
                          {t.name}
                        </SelectItem>
                      ))}
                    </SelectInput>
                    {/* The text is the switch's own label. Showing it again
                        is always allowed; hiding it only while empty. */}
                    <ToggleSwitch
                      size="sm"
                      isSelected={!personalHidden}
                      isDisabled={
                        personalVisibilityMutation.isPending ||
                        (!personalHidden && hideBlocked !== null)
                      }
                      onValueChange={(show) =>
                        personalVisibilityMutation.mutate(!show)
                      }
                      className="py-1">
                      <span className="ml-1 flex min-w-0 flex-col">
                        <span className="text-sm font-medium">
                          Show personal workspace
                        </span>
                        <span className="text-xs text-default-400">
                          {!personalHidden && hideBlocked
                            ? hideBlocked
                            : "When off, Personal leaves the workspace switcher and Settings. The API can still use it."}
                        </span>
                      </span>
                    </ToggleSwitch>
                    {workspaceError && (
                      <p className="text-[11px] text-danger">
                        {workspaceError}
                      </p>
                    )}
                  </ModalSection>

                </SettingsPanel>

                {/* =========================== SECURITY =========================== */}
                {showPasswordSection && (
                  <SettingsPanel id="security">
                    <ModalSection title="Change password">
                      <form
                        onSubmit={onPasswordSubmit}
                        className="space-y-2.5">
                        <div>
                          <label
                            htmlFor="old-password"
                            className={fieldLabel}>
                            Current password
                          </label>
                          <TextInput
                            id="old-password"
                            type={showPw ? "text" : "password"}
                            value={oldPassword}
                            onValueChange={setOldPassword}
                            size="sm"
                            autoComplete="current-password"
                            endContent={
                              <button
                                type="button"
                                onClick={() => setShowPw((v) => !v)}
                                className="transition-colors text-default-400 hover:text-default-200"
                                aria-label={
                                  showPw ? "Hide password" : "Show password"
                                }>
                                {showPw ? (
                                  <EyeOff size={16} />
                                ) : (
                                  <Eye size={16} />
                                )}
                              </button>
                            }
                          />
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <div>
                            <label
                              htmlFor="new-password"
                              className={fieldLabel}>
                              New password
                            </label>
                            <TextInput
                              id="new-password"
                              type={showPw ? "text" : "password"}
                              value={newPassword}
                              onValueChange={setNewPassword}
                              size="sm"
                              autoComplete="new-password"
                            />
                          </div>
                          <div>
                            <label
                              htmlFor="confirm-password"
                              className={fieldLabel}>
                              Confirm new password
                            </label>
                            <TextInput
                              id="confirm-password"
                              type={showPw ? "text" : "password"}
                              value={confirmPassword}
                              onValueChange={setConfirmPassword}
                              size="sm"
                              autoComplete="new-password"
                            />
                          </div>
                        </div>
                        <PasswordChecklist
                          checks={passwordChecks}
                          breachCheck={!!policyQuery.data?.breach_check_enabled}
                          columns={2}
                        />
                        {passwordError && (
                          <p className="text-[11px] text-danger">
                            {passwordError}
                          </p>
                        )}
                        <div className="flex items-center justify-end gap-3 pt-1">
                          {passwordBlocker && (
                            <span className="text-[11px] text-default-500 text-right">
                              {passwordBlocker}
                            </span>
                          )}
                          <Button
                            type="submit"
                            variant="outline"
                            size="sm"
                            className="font-medium"
                            isLoading={passwordMutation.isPending}
                            isDisabled={
                              !oldPassword ||
                              !newPassword ||
                              !confirmPassword ||
                              !policySatisfied ||
                              !passwordsMatch
                            }
                            startContent={
                              passwordSaved ? <Check size={14} /> : undefined
                            }>
                            {passwordSaved ? "Updated" : "Update password"}
                          </Button>
                        </div>
                      </form>
                    </ModalSection>

                    <MfaSection />
                  </SettingsPanel>
                )}

                {/* =========================== API TOKEN =========================== */}
                <SettingsPanel id="api-token">
                  <ModalSection title="API token">
                    <p className="-mt-2 text-xs leading-relaxed text-default-500">
                      Use this token in the{" "}
                      <code className="font-mono text-default-400">
                        Authorization: Bearer
                      </code>{" "}
                      header to call the IPMaze API from scripts and CLIs.
                    </p>

                    {tokenError && (
                      <p className="text-[11px] text-danger">
                        {tokenError}
                      </p>
                    )}

                    {tokenQuery.isLoading ? (
                      <p className="text-xs italic text-default-500">
                        Loading token…
                      </p>
                    ) : tokenQuery.data?.token ? (
                      <div className="space-y-2.5">
                        {/* The token copies itself, masked or not, glyph
                            after it (#205); the eye only shows it. */}
                        <div className="flex h-9 items-center gap-2 rounded-xl border border-[var(--field-border)] bg-[var(--field-background)] px-3">
                          <span className="min-w-0 flex-1">
                            <CopyableValue
                              value={tokenQuery.data.token}
                              kind="API token"
                              secret
                              className="font-mono text-xs tracking-tight hover:text-foreground">
                              {showToken ? tokenQuery.data.token : TOKEN_MASK}
                            </CopyableValue>
                          </span>
                          <button
                            type="button"
                            onClick={() => setShowToken((v) => !v)}
                            className="shrink-0 transition-colors text-default-400 hover:text-foreground"
                            aria-label={showToken ? "Hide token" : "Show token"}>
                            {showToken ? <EyeOff size={14} /> : <Eye size={14} />}
                          </button>
                        </div>

                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            startContent={<RotateCw size={12} />}
                            className="font-medium"
                            isLoading={resetTokenMutation.isPending}
                            onPress={() => setShowResetTokenConfirm(true)}>
                            Reset
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            startContent={<Trash2 size={12} />}
                            className="font-medium text-danger"
                            isLoading={revokeTokenMutation.isPending}
                            onPress={() => setShowRevokeTokenConfirm(true)}>
                            Revoke
                          </Button>
                        </div>
                      </div>
                    ) : (
                      // No token yet: the button alone says so.
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        startContent={<Key size={14} />}
                        className="self-start font-medium"
                        isLoading={resetTokenMutation.isPending}
                        onPress={() => resetTokenMutation.mutate()}>
                        Generate token
                      </Button>
                    )}
                  </ModalSection>
                </SettingsPanel>

                {/* ========================= APPEARANCE ========================= */}
                <SettingsPanel id="appearance">
                  {/* Theme ---------------------------------------------- */}
                  <ModalSection title="Theme">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <p className="text-xs leading-relaxed text-default-500">
                        {preference === "system"
                          ? `Follows your device — ${isDark ? "dark" : "light"} right now.`
                          : `Always ${preference}.`}
                      </p>
                      <Segmented<ThemePreference>
                        label="Theme"
                        value={preference}
                        onChange={setPreference}
                        options={[
                          {
                            id: "light",
                            label: "Light",
                            icon: <Sun size={14} strokeWidth={1.75} />,
                          },
                          {
                            id: "dark",
                            label: "Dark",
                            icon: <Moon size={14} strokeWidth={1.75} />,
                          },
                          {
                            id: "system",
                            label: "System",
                            icon: <Monitor size={14} strokeWidth={1.75} />,
                          },
                        ]}
                      />
                    </div>
                  </ModalSection>

                  {/* Accent --------------------------------------------- */}
                  <ModalSection title="Accent">
                    <p className="-mt-2 text-xs text-default-500 leading-relaxed">
                      Pick a base color. The app generates a matching
                      palette and applies it everywhere.
                    </p>
                    <div className="flex flex-wrap gap-2.5">
                      {ACCENT_PRESETS.map((preset) => {
                        const selected =
                          preset.hex.toLowerCase() ===
                          accent.hex.toLowerCase();
                        return (
                          <button
                            key={preset.hex}
                            type="button"
                            aria-label={preset.name}
                            title={preset.name}
                            onClick={() => setAccent(preset)}
                            className={
                              "w-8 h-8 rounded-full transition-transform hover:scale-110 outline-none " +
                              (selected
                                ? "ring-2 ring-offset-2 ring-offset-content1 ring-foreground/80 scale-110"
                                : "ring-1 ring-foreground/10")
                            }
                            style={{ backgroundColor: preset.hex }}
                          />
                        );
                      })}
                      <Popover>
                        <Pressable>
                          <button
                            type="button"
                            aria-label="Custom color"
                            title="Custom"
                            className="w-8 h-8 transition-transform rounded-full ring-1 ring-foreground/10 hover:scale-110"
                            style={{
                              background:
                                "conic-gradient(from 0deg, #ef4444, #f59e0b, #10b981, #06b6d4, #6366f1, #ec4899, #ef4444)",
                            }}
                          />
                        </Pressable>
                        <Popover.Content
                          placement="bottom"
                          className="rounded-large bg-content2/95 border border-foreground/[0.08] backdrop-blur-xl">
                          <Popover.Dialog
                            aria-label="Custom accent color"
                            className="flex flex-col gap-2.5 p-3">
                            <HexColorPicker
                              color={accent.hex}
                              onChange={(hex) =>
                                setAccent({ name: "Custom", hex })
                              }
                              style={{ width: 200, height: 160 }}
                            />
                            <div className="flex items-center gap-2">
                              <span className="text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium">
                                Hex
                              </span>
                              <HexColorInput
                                prefixed
                                color={accent.hex}
                                onChange={(hex) =>
                                  setAccent({ name: "Custom", hex })
                                }
                                className="flex-1 px-2 py-1 rounded-md bg-foreground/[0.04] border border-foreground/[0.08] text-sm font-mono uppercase outline-none focus:border-primary/70 focus:bg-foreground/[0.05]"
                              />
                            </div>
                          </Popover.Dialog>
                        </Popover.Content>
                      </Popover>
                    </div>
                    <p className="text-[10px] text-default-500">
                      Selected:{" "}
                      <span className="font-medium text-foreground">
                        {accent.name}
                      </span>{" "}
                      ({accent.hex.toUpperCase()})
                    </p>
                  </ModalSection>
                </SettingsPanel>

                {/* ============================= DATA ============================= */}
                {!personalHidden && (
                <SettingsPanel id="data">
                  <ModalSection title="Backup & restore">
                    <p className="-mt-2 text-xs leading-relaxed text-default-500">
                      Export a JSON snapshot of every site, network, Wi-Fi,
                      host, interface and label in{" "}
                      <span className="text-foreground font-medium">
                        your personal workspace
                      </span>{" "}
                      (tenant workspaces are backed up from their own
                      settings). Importing{" "}
                      <span className="text-danger">replaces everything</span>{" "}
                      in your personal workspace — the file holds no real IDs,
                      so it's safe to share or move between accounts.
                    </p>

                    {dataError && (
                      <p className="text-[11px] text-danger">
                        {dataError}
                      </p>
                    )}
                    {importResult && (
                      <p className="text-[11px] text-success">
                        Imported {importResult.sites} sites,{" "}
                        {importResult.wifis} Wi-Fi, {importResult.labels}{" "}
                        labels, {importResult.clusters} clusters,{" "}
                        {importResult.networks} networks, {importResult.hosts}{" "}
                        hosts, {importResult.interfaces} interfaces,{" "}
                        {importResult.vips} VIPs.
                      </p>
                    )}
                    {importResult && importResult.warnings.length > 0 && (
                      <ul
                        aria-label="Import warnings"
                        className="rounded-lg bg-warning/10 border border-warning/25 px-3 py-2 text-[11px] text-warning space-y-1"
                      >
                        {importResult.warnings.map((w) => (
                          <li key={w}>{w}</li>
                        ))}
                      </ul>
                    )}

                    <div className="flex flex-wrap gap-2">
                      {/* The Data tab's one primary. */}
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        startContent={<Download size={14} />}
                        className="font-medium"
                        isLoading={isExporting}
                        onPress={onExport}>
                        Export to JSON
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        startContent={<Upload size={14} />}
                        className="font-medium"
                        isDisabled={importMutation.isPending}
                        onPress={() => fileInputRef.current?.click()}>
                        Import from JSON…
                      </Button>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="application/json,.json"
                        hidden
                        onChange={onFileSelected}
                      />
                    </div>
                  </ModalSection>

                  {/* Convert to tenant (personal scope only) -------- */}
                  {activeTenantId === null && (
                    <ModalSection title="Convert to tenant">
                      <p className="-mt-2 text-xs leading-relaxed text-default-500">
                        Move everything in your personal workspace into a
                        new shared tenant where you'll be the admin —
                        useful when a side project grows into something you
                        want to share. Your personal workspace ends up
                        empty.
                      </p>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        startContent={<Building2 size={14} />}
                        className="self-start font-medium"
                        onPress={() => setShowConvertToTenant(true)}>
                        Convert to tenant…
                      </Button>
                    </ModalSection>
                  )}

                  {/* Danger zone — delete personal workspace -------- */}
                  <ModalSection title="Danger zone">
                    <p className="-mt-2 text-xs leading-relaxed text-default-500">
                      Permanently delete every site, network, Wi-Fi, host,
                      interface, label and cluster in{" "}
                      <span className="text-foreground font-medium">
                        your personal workspace
                      </span>
                      . Your account stays active and any tenant workspaces
                      you belong to are unaffected. This cannot be undone.
                    </p>
                    {personalDeleted && (
                      <p className="text-[11px] text-success">
                        Personal workspace deleted.
                      </p>
                    )}
                    <Button
                      type="button"
                      variant="danger-soft"
                      size="sm"
                      startContent={<Trash2 size={14} />}
                      className="self-start font-medium"
                      isLoading={deletePersonalMutation.isPending}
                      onPress={() => setShowDeletePersonalConfirm(true)}>
                      Delete personal workspace
                    </Button>
                  </ModalSection>
                </SettingsPanel>
                )}
              </SettingsTabs>
            </ModalBody>

            <ModalFooter className="flex justify-between gap-2 pt-3">
              <Button
                variant="ghost"
                size="sm"
                className="text-danger"
                startContent={<LogOut size={14} />}
                onPress={onSignOut}>
                Sign out
              </Button>
              <Button variant="outline" size="sm" onPress={close}>
                Done
              </Button>
            </ModalFooter>
          </>
        )}
      </Modal>

      <ConfirmDialog
        isOpen={pendingImport !== null}
        onClose={() => setPendingImport(null)}
        onConfirm={() => importMutation.mutate()}
        title="Replace all your data?"
        description={
          <>
            This will{" "}
            <span className="font-medium text-foreground">
              permanently delete
            </span>{" "}
            every site, network, Wi-Fi, host, interface and label you currently
            own, and replace them with the contents of the imported file. This
            action cannot be undone.
          </>
        }
        confirmLabel="Replace everything"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Upload size={18} strokeWidth={2} />}
        isLoading={importMutation.isPending}
      />

      <ConfirmDialog
        isOpen={showResetTokenConfirm}
        onClose={() => setShowResetTokenConfirm(false)}
        onConfirm={() => resetTokenMutation.mutate()}
        title="Reset API token?"
        description={
          <>
            Any scripts using the current token will stop working as soon as the
            new one is issued. This cannot be undone.
          </>
        }
        confirmLabel="Reset token"
        cancelLabel="Cancel"
        variant="warning"
        icon={<RotateCw size={18} strokeWidth={2} />}
        isLoading={resetTokenMutation.isPending}
      />

      <ConfirmDialog
        isOpen={showRevokeTokenConfirm}
        onClose={() => setShowRevokeTokenConfirm(false)}
        onConfirm={() => revokeTokenMutation.mutate()}
        title="Revoke API token?"
        description={
          <>
            Any scripts using this token will stop working immediately. You can
            generate a new one later.
          </>
        }
        confirmLabel="Revoke"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={revokeTokenMutation.isPending}
      />

      <ConfirmDialog
        isOpen={showDeletePersonalConfirm}
        onClose={() => setShowDeletePersonalConfirm(false)}
        onConfirm={() => deletePersonalMutation.mutate()}
        title="Delete personal workspace?"
        description={
          <>
            This permanently removes{" "}
            <span className="text-foreground font-medium">
              every personal site, network, Wi-Fi, host, interface, label and
              cluster
            </span>{" "}
            you own. Your account stays active and any tenant workspaces you
            belong to are unaffected. This cannot be undone.
          </>
        }
        confirmLabel="Delete everything"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deletePersonalMutation.isPending}
      />

      <ConvertToTenantModal
        isOpen={showConvertToTenant}
        onClose={() => setShowConvertToTenant(false)}
        onConverted={onClose}
      />
    </>
  );
}
