import { type ReactNode, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Button,
  Chip,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectItem,
  Switch,
  Tab,
  Tabs,
  Tooltip,
} from "@heroui/react";
import { HexColorInput, HexColorPicker } from "react-colorful";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Building2,
  Check,
  Copy,
  Database,
  Download,
  Eye,
  EyeOff,
  Key,
  LogOut,
  Moon,
  Palette,
  RotateCw,
  Sun,
  Trash2,
  Upload,
  User as UserIcon,
  X,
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
import { ApiError } from "@/api/client";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ACCENT_PRESETS, useTheme } from "@/theme/ThemeContext";
import { fileToResizedAvatar, profileAvatarSrc } from "@/lib/avatar";
import { getInitials } from "@/lib/utils";

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  isDark: boolean;
  onThemeChange: (isDark: boolean) => void;
}

const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1 mb-1";

const inputClassNames = {
  inputWrapper:
    "bg-foreground/[0.03] border-foreground/[0.08] data-[hover=true]:border-foreground/[0.15] group-data-[focus=true]:border-primary/70 group-data-[focus=true]:bg-foreground/[0.05] data-[focus-visible=true]:!ring-0 data-[focus-visible=true]:!ring-offset-0 shadow-none",
  input: "text-sm placeholder:text-default-500",
};

const sectionTitle =
  "text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1 mb-2";

const dividerSection = "pt-4 mt-4 border-t border-foreground/[0.06]";

const WORKSPACE_ROLE_LABEL: Record<string, string> = {
  admin: "Admin",
  manager: "Manager",
  viewer: "Viewer",
};

export function SettingsModal({
  isOpen,
  onClose,
  isDark,
  onThemeChange,
}: SettingsModalProps) {
  const { user, refresh, logout, config } = useAuth();
  const { tenants, activeTenantId } = useTenant();
  const { accent, setAccent } = useTheme();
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
      <Tooltip
        content={managedSettingTooltip}
        delay={300}
        radius="md"
        placement="top"
        classNames={{
          content: "bg-content1/95 border border-foreground/[0.08]",
        }}
      >
        <div className="block cursor-not-allowed">{content}</div>
      </Tooltip>
    );
  };

  // Active tab
  const [selectedTab, setSelectedTab] = useState<string>("account");

  // Account state
  const [username, setUsername] = useState(user?.username ?? "");
  const [fullName, setFullName] = useState(user?.full_name ?? "");
  const [email, setEmail] = useState(user?.email ?? "");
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
  const [tokenCopied, setTokenCopied] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [showResetTokenConfirm, setShowResetTokenConfirm] = useState(false);
  const [showRevokeTokenConfirm, setShowRevokeTokenConfirm] = useState(false);

  // Reset every transient piece of state when the modal opens.
  useEffect(() => {
    if (isOpen && user) {
      setSelectedTab("account");
      setUsername(user.username);
      setFullName(user.full_name ?? "");
      setEmail(user.email ?? "");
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
      setTokenCopied(false);
      setTokenError(null);
      setShowResetTokenConfirm(false);
      setShowRevokeTokenConfirm(false);
    }
  }, [isOpen, user]);

  // ---- API token (load + reset + revoke) -----------------------------
  const tokenQuery = useQuery({
    queryKey: ["api-token"],
    queryFn: getApiToken,
    enabled: isOpen,
    staleTime: 0,
  });

  const resetTokenMutation = useMutation({
    mutationFn: resetApiToken,
    onSuccess: (data) => {
      setTokenError(null);
      // Surface the new value in cleartext so the user can copy
      // immediately without another reveal click.
      setShowToken(true);
      setTokenCopied(false);
      setShowResetTokenConfirm(false);
      queryClient.setQueryData(["api-token"], data);
    },
    onError: (err) => {
      setTokenError(err instanceof Error ? err.message : "Token reset failed.");
    },
  });

  const revokeTokenMutation = useMutation({
    mutationFn: revokeApiToken,
    onSuccess: () => {
      setTokenError(null);
      setShowToken(false);
      setTokenCopied(false);
      setShowRevokeTokenConfirm(false);
      queryClient.setQueryData(["api-token"], { token: null });
    },
    onError: (err) => {
      setTokenError(
        err instanceof Error ? err.message : "Token revoke failed.",
      );
    },
  });

  const onCopyToken = async () => {
    const value = tokenQuery.data?.token;
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setTokenCopied(true);
      setTimeout(() => setTokenCopied(false), 1500);
    } catch {
      setTokenError("Clipboard access denied — copy manually.");
    }
  };

  // ---- Account update ------------------------------------------------
  const accountMutation = useMutation({
    mutationFn: async () => {
      if (!user || !profileEditingAllowed) return;
      const updates: {
        username?: string;
        full_name?: string | null;
        email?: string | null;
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
      }
      if (Object.keys(updates).length === 0) {
        return;
      }
      await updateUser(user.id, updates);
    },
    onSuccess: async () => {
      await refresh();
      setAccountError(null);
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
        setAccountError(managedSettingTooltip);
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
  // revoked) isn't in `tenants`, so it gracefully shows "Personal".
  const defaultWorkspaceKey =
    user?.default_tenant_id &&
    tenants.some((t) => t.id === user.default_tenant_id)
      ? user.default_tenant_id
      : "personal";

  // ---- Avatar (upload / remove) --------------------------------------
  // Updates run as a one-off PUT on /api/users/{id} with the resized
  // base64 (or null to clear). refresh() pulls the new value into
  // AuthContext so Sidebar and Settings re-render together.
  const avatarMutation = useMutation({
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
  const passwordChecks: PolicyCheck[] = [
    ...policyChecks,
    { label: "Passwords match", ok: passwordsMatch },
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
    mutationFn: async () => {
      if (!pendingImport) throw new Error("No import staged.");
      // Personal-only — see onExport.
      return importAll(pendingImport, true, { tenant: null });
    },
    onSuccess: (summary) => {
      setImportResult({ ...summary.imported, warnings: summary.warnings ?? [] });
      setPendingImport(null);
      queryClient.invalidateQueries();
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
    mutationFn: deletePersonalWorkspace,
    onSuccess: () => {
      setShowDeletePersonalConfirm(false);
      setDataError(null);
      setImportResult(null);
      setPersonalDeleted(true);
      setTimeout(() => setPersonalDeleted(false), 2500);
      // Personal data is gone — every cached list/detail is stale.
      queryClient.invalidateQueries();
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

  const accountChanged =
    user !== null &&
    (username.trim() !== user.username ||
      fullName.trim() !== (user.full_name ?? "") ||
      email.trim() !== (user.email ?? ""));

  const onSignOut = async () => {
    await logout();
    onClose();
    navigate("/login");
  };

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      backdrop="blur"
      size="xl"
      placement="center"
      scrollBehavior="inside"
      classNames={{
        // Desktop: `sm:h-auto` + `sm:!max-h-[85vh]`, the same shape every
        // form modal uses — the dialog hugs its content and only the body
        // scrolls (scrollBehavior="inside"), header and footer stay put.
        // Mobile keeps the full-screen sheet.
        base: "sm:!rounded-3xl !rounded-none !m-0 sm:my-0 h-dvh sm:h-auto !max-h-dvh sm:!max-h-[85vh] bg-content1/95 border border-foreground/[0.08]",
        // The dvh clamp on the wrapper's child is a MOBILE guard and has to
        // stay scoped to it: unscoped it also matches on desktop, where it
        // wins over the base's own max-height — same specificity, but
        // Tailwind emits arbitrary-variant utilities after the responsive
        // ones — and stretches the dialog back to the full viewport.
        wrapper: "items-stretch sm:items-center !p-0 sm:p-4 max-sm:[&>*]:!max-h-dvh",
        backdrop: "bg-background/70 backdrop-blur-md",
        header: "border-b border-foreground/[0.06] pt-safe-modal sm:!pt-3",
        footer: "border-t border-foreground/[0.06] pb-safe-modal sm:!pb-3",
        closeButton: "hover:bg-foreground/[0.06] top-safe-modal sm:!top-2",
      }}>
      <ModalContent>
        {(close) => (
          <>
            <ModalHeader className="pb-3">
              <span className="text-base font-semibold tracking-tight">
                Settings
              </span>
            </ModalHeader>

            <ModalBody className="py-4">
              <Tabs
                selectedKey={selectedTab}
                onSelectionChange={(key) => setSelectedTab(String(key))}
                variant="underlined"
                color="primary"
                size="md"
                aria-label="Settings tabs"
                classNames={{
                  base: "w-full",
                  tabList: "gap-4 p-0 border-b border-foreground/[0.06] -mt-1",
                  cursor: "bg-primary",
                  tab: "px-2 h-9 data-[selected=true]:font-medium",
                  tabContent:
                    "text-default-400 group-data-[selected=true]:text-foreground",
                  panel: "pt-4 px-0",
                }}>
                {/* ============================ ACCOUNT ============================ */}
                <Tab
                  key="account"
                  title={
                    <span className="inline-flex items-center gap-1.5 text-sm">
                      <UserIcon size={14} strokeWidth={1.75} />
                      Account
                    </span>
                  }>
                  <div>
                    {/* Profile -------------------------------------------- */}
                    <section>
                      <h3 className={sectionTitle}>Profile</h3>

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
                              <div className="flex items-center justify-center w-16 h-16 text-lg font-semibold text-white rounded-full bg-gradient-primary-vivid ring-1 ring-foreground/10">
                                {getInitials(
                                  user?.full_name ?? user?.username,
                                  "??",
                                )}
                              </div>
                            )}

                            {profileEditingAllowed && (
                              <div className="absolute inset-0 flex items-center justify-center transition-opacity rounded-full opacity-0 pointer-events-none bg-background/70 backdrop-blur-sm group-hover:opacity-100 group-focus-within:opacity-100">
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
                              <Input
                                id="settings-username"
                                aria-label="Username"
                                value={username}
                                onValueChange={setUsername}
                                isDisabled={!profileEditingAllowed}
                                variant="bordered"
                                radius="md"
                                size="sm"
                                autoCapitalize="off"
                                autoCorrect="off"
                                spellCheck="false"
                                classNames={inputClassNames}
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
                              <Input
                                id="settings-fullname"
                                aria-label="Display name"
                                value={fullName}
                                onValueChange={setFullName}
                                isDisabled={!profileEditingAllowed}
                                variant="bordered"
                                radius="md"
                                size="sm"
                                classNames={inputClassNames}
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
                              <Input
                                id="settings-email"
                                aria-label="Email"
                                type="email"
                                value={email}
                                onValueChange={setEmail}
                                isDisabled={!profileEditingAllowed}
                                variant="bordered"
                                radius="md"
                                size="sm"
                                autoCapitalize="off"
                                autoCorrect="off"
                                spellCheck="false"
                                classNames={inputClassNames}
                                description="Used for Gravatar when no custom avatar is uploaded."
                              />,
                            )}
                          </div>
                        </div>
                      </div>
                      {showManagedProfileNotice && (
                        <p className="text-[11px] text-default-500 mt-2 pl-1">
                          This setting is managed by your organization.
                        </p>
                      )}
                      {avatarError && (
                        <p className="text-[11px] text-danger mt-2 pl-1">
                          {avatarError}
                        </p>
                      )}
                      {accountError && (
                        <p className="text-[11px] text-danger mt-2 pl-1">
                          {accountError}
                        </p>
                      )}
                      {profileEditingAllowed && (
                        <div className="flex justify-end mt-3">
                          <Button
                            color="primary"
                            size="sm"
                            className="!rounded-2xl shadow-glow-sm font-medium"
                            isLoading={accountMutation.isPending}
                            isDisabled={!accountChanged}
                            onPress={() => accountMutation.mutate()}
                            startContent={
                              accountSaved ? <Check size={14} /> : undefined
                            }>
                            {accountSaved ? "Saved" : "Save changes"}
                          </Button>
                        </div>
                      )}
                    </section>

                    {/* Default workspace --------------------------------- */}
                    <section className={dividerSection}>
                      <h3 className={sectionTitle}>Default workspace</h3>
                      <p className="pl-1 mb-3 text-xs leading-relaxed text-default-500">
                        The workspace you land in when you sign in. Changes
                        apply on your next login.
                      </p>
                      <Select
                        aria-label="Default workspace"
                        className="max-w-sm"
                        variant="bordered"
                        radius="md"
                        size="sm"
                        selectedKeys={[defaultWorkspaceKey]}
                        disallowEmptySelection
                        isDisabled={defaultWorkspaceMutation.isPending}
                        onChange={(e) => {
                          const v = e.target.value;
                          if (!v) return;
                          const next = v === "personal" ? null : v;
                          if (next === (user?.default_tenant_id ?? null)) return;
                          defaultWorkspaceMutation.mutate(next);
                        }}
                        classNames={{ trigger: inputClassNames.inputWrapper }}>
                        {[
                          <SelectItem key="personal" textValue="Personal">
                            Personal
                          </SelectItem>,
                          ...tenants.map((t) => (
                            <SelectItem
                              key={t.id}
                              textValue={t.name}
                              endContent={
                                <Chip
                                  size="sm"
                                  radius="full"
                                  variant="flat"
                                  color={t.role === "viewer" ? "default" : "primary"}
                                  classNames={{
                                    content: "text-[10px] font-medium",
                                  }}>
                                  {WORKSPACE_ROLE_LABEL[t.role] ?? t.role}
                                </Chip>
                              }>
                              {t.name}
                            </SelectItem>
                          )),
                        ]}
                      </Select>
                      {workspaceError && (
                        <p className="text-[11px] text-danger mt-2 pl-1">
                          {workspaceError}
                        </p>
                      )}
                    </section>

                    {/* Change password (hidden in OIDC mode) -------------- */}
                    {showPasswordSection && (
                      <section className={dividerSection}>
                        <h3 className={sectionTitle}>Change password</h3>
                        <form
                          onSubmit={onPasswordSubmit}
                          className="space-y-2.5">
                          <div>
                            <label
                              htmlFor="old-password"
                              className={fieldLabel}>
                              Current password
                            </label>
                            <Input
                              id="old-password"
                              type={showPw ? "text" : "password"}
                              value={oldPassword}
                              onValueChange={setOldPassword}
                              variant="bordered"
                              radius="md"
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
                              classNames={inputClassNames}
                            />
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <div>
                              <label
                                htmlFor="new-password"
                                className={fieldLabel}>
                                New password
                              </label>
                              <Input
                                id="new-password"
                                type={showPw ? "text" : "password"}
                                value={newPassword}
                                onValueChange={setNewPassword}
                                variant="bordered"
                                radius="md"
                                size="sm"
                                autoComplete="new-password"
                                classNames={inputClassNames}
                              />
                            </div>
                            <div>
                              <label
                                htmlFor="confirm-password"
                                className={fieldLabel}>
                                Confirm new password
                              </label>
                              <Input
                                id="confirm-password"
                                type={showPw ? "text" : "password"}
                                value={confirmPassword}
                                onValueChange={setConfirmPassword}
                                variant="bordered"
                                radius="md"
                                size="sm"
                                autoComplete="new-password"
                                classNames={inputClassNames}
                              />
                            </div>
                          </div>
                          {passwordChecks.length > 0 && (
                            <ul
                              className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-0.5 pl-1"
                              aria-label="Password requirements">
                              {passwordChecks.map((c) => (
                                <li
                                  key={c.label}
                                  className={`flex items-center gap-1.5 text-[11px] transition-colors ${
                                    c.ok ? "text-success" : "text-default-500"
                                  }`}>
                                  {c.ok ? (
                                    <Check size={12} strokeWidth={2.5} />
                                  ) : (
                                    <X size={12} strokeWidth={2.5} />
                                  )}
                                  <span>{c.label}</span>
                                </li>
                              ))}
                            </ul>
                          )}
                          {policyQuery.data?.breach_check_enabled && (
                            <p className="text-[10px] text-default-500 italic mt-1.5 pl-1">
                              Passwords are also checked against known data
                              breaches on submit.
                            </p>
                          )}
                          {passwordError && (
                            <p className="text-[11px] text-danger pl-1">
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
                              color="primary"
                              size="sm"
                              className="!rounded-2xl shadow-glow-sm font-medium"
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
                      </section>
                    )}

                    {/* Two-factor authentication (local accounts only —
                        the IdP owns it in OIDC mode) ------------------- */}
                    {showPasswordSection && <MfaSection />}

                    {/* API token ------------------------------------------ */}
                    <section className={dividerSection}>
                      <h3 className={sectionTitle}>API token</h3>
                      <p className="pl-1 mb-3 text-xs leading-relaxed text-default-500">
                        Use this token in the{" "}
                        <code className="font-mono text-default-400">
                          Authorization: Bearer
                        </code>{" "}
                        header to call the IPMaze API from scripts and CLIs.
                      </p>

                      {tokenError && (
                        <p className="text-[11px] text-danger mb-2 pl-1">
                          {tokenError}
                        </p>
                      )}

                      {tokenQuery.isLoading ? (
                        <p className="text-xs italic text-default-500">
                          Loading token…
                        </p>
                      ) : tokenQuery.data?.token ? (
                        <div className="space-y-2.5">
                          <Input
                            aria-label="API token"
                            value={tokenQuery.data.token}
                            type={showToken ? "text" : "password"}
                            readOnly
                            variant="bordered"
                            radius="md"
                            size="sm"
                            classNames={{
                              inputWrapper: inputClassNames.inputWrapper,
                              input:
                                "text-xs font-mono tracking-tight placeholder:text-default-500",
                            }}
                            endContent={
                              <button
                                type="button"
                                onClick={() => setShowToken((v) => !v)}
                                className="transition-colors text-default-400 hover:text-default-200"
                                aria-label={
                                  showToken ? "Hide token" : "Show token"
                                }>
                                {showToken ? (
                                  <EyeOff size={14} />
                                ) : (
                                  <Eye size={14} />
                                )}
                              </button>
                            }
                          />

                          <Button
                            type="button"
                            color="primary"
                            className="!rounded-2xl w-full font-medium"
                            startContent={
                              tokenCopied ? (
                                <Check size={16} />
                              ) : (
                                <Copy size={16} />
                              )
                            }
                            onPress={onCopyToken}>
                            {tokenCopied ? "Copied!" : "Copy token"}
                          </Button>

                          <div className="flex flex-wrap gap-2">
                            <Button
                              type="button"
                              variant="flat"
                              color="warning"
                              size="sm"
                              startContent={<RotateCw size={12} />}
                              className="!rounded-2xl font-medium"
                              isLoading={resetTokenMutation.isPending}
                              onPress={() => setShowResetTokenConfirm(true)}>
                              Reset
                            </Button>
                            <Button
                              type="button"
                              variant="light"
                              color="danger"
                              size="sm"
                              startContent={<Trash2 size={12} />}
                              className="!rounded-2xl font-medium"
                              isLoading={revokeTokenMutation.isPending}
                              onPress={() => setShowRevokeTokenConfirm(true)}>
                              Revoke
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                          <p className="text-xs italic text-default-500">
                            No token generated yet.
                          </p>
                          <Button
                            type="button"
                            color="primary"
                            size="sm"
                            startContent={<Key size={14} />}
                            className="!rounded-2xl shadow-glow-sm font-medium"
                            isLoading={resetTokenMutation.isPending}
                            onPress={() => resetTokenMutation.mutate()}>
                            Generate token
                          </Button>
                        </div>
                      )}
                    </section>
                  </div>
                </Tab>

                {/* ========================= APPEARANCE ========================= */}
                <Tab
                  key="appearance"
                  title={
                    <span className="inline-flex items-center gap-1.5 text-sm">
                      <Palette size={14} strokeWidth={1.75} />
                      Appearance
                    </span>
                  }>
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
                    {/* Theme ---------------------------------------------- */}
                    <div className="flex items-center justify-between gap-4">
                      <div className="flex items-center gap-3">
                        <div className="w-9 h-9 rounded-xl bg-foreground/[0.04] border border-foreground/[0.06] flex items-center justify-center text-default-500">
                          {isDark ? (
                            <Moon size={16} strokeWidth={1.75} />
                          ) : (
                            <Sun size={16} strokeWidth={1.75} />
                          )}
                        </div>
                        <div className="leading-tight">
                          <p className="text-sm font-medium">Theme</p>
                          <p className="text-xs text-default-500 mt-0.5">
                            {isDark ? "Dark mode" : "Light mode"}
                          </p>
                        </div>
                      </div>
                      <Switch
                        size="md"
                        color="primary"
                        isSelected={isDark}
                        onValueChange={onThemeChange}
                        thumbIcon={({ isSelected, className }) =>
                          isSelected ? (
                            <Moon className={className} size={10} />
                          ) : (
                            <Sun className={className} size={10} />
                          )
                        }
                      />
                    </div>

                    {/* Accent --------------------------------------------- */}
                    <div>
                      <div className="mb-3 leading-tight">
                        <p className="text-sm font-medium">Accent</p>
                        <p className="text-xs text-default-500 mt-0.5 leading-relaxed">
                          Pick a base color. The app generates a matching
                          palette and applies it everywhere.
                        </p>
                      </div>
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
                        <Popover
                          placement="bottom"
                          backdrop="opaque"
                          classNames={{
                            content:
                              "bg-content2/95 border border-foreground/[0.08] backdrop-blur-xl p-3",
                          }}>
                          <PopoverTrigger>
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
                          </PopoverTrigger>
                          <PopoverContent>
                            <div className="flex flex-col gap-2.5">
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
                            </div>
                          </PopoverContent>
                        </Popover>
                      </div>
                      <p className="text-[10px] text-default-500 mt-3">
                        Selected:{" "}
                        <span className="font-medium text-foreground">
                          {accent.name}
                        </span>{" "}
                        ({accent.hex.toUpperCase()})
                      </p>
                    </div>
                  </div>
                </Tab>

                {/* ============================= DATA ============================= */}
                <Tab
                  key="data"
                  title={
                    <span className="inline-flex items-center gap-1.5 text-sm">
                      <Database size={14} strokeWidth={1.75} />
                      Data
                    </span>
                  }>
                  <div className="space-y-3">
                    <div className="flex items-start gap-3">
                      <div className="w-9 h-9 rounded-xl bg-foreground/[0.04] border border-foreground/[0.06] flex items-center justify-center text-default-500 shrink-0">
                        <Database size={16} strokeWidth={1.75} />
                      </div>
                      <p className="text-xs leading-relaxed text-default-500">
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
                    </div>

                    {dataError && (
                      <p className="text-[11px] text-danger pl-1">
                        {dataError}
                      </p>
                    )}
                    {importResult && (
                      <p className="text-[11px] text-success pl-1">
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
                      <Button
                        type="button"
                        color="primary"
                        size="sm"
                        startContent={<Download size={14} />}
                        className="!rounded-2xl shadow-glow-sm font-medium"
                        isLoading={isExporting}
                        onPress={onExport}>
                        Export to JSON
                      </Button>
                      <Button
                        type="button"
                        variant="bordered"
                        size="sm"
                        startContent={<Upload size={14} />}
                        className="!rounded-2xl font-medium"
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

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-1">
                      {/* Convert to tenant (personal scope only) -------- */}
                      {activeTenantId === null && (
                        <section>
                          <h3 className={sectionTitle}>Convert to tenant</h3>
                          <p className="pl-1 mb-3 text-xs leading-relaxed text-default-500">
                            Move everything in your personal workspace into a
                            new shared tenant where you'll be the admin —
                            useful when a side project grows into something you
                            want to share. Your personal workspace ends up
                            empty.
                          </p>
                          <Button
                            type="button"
                            color="primary"
                            size="sm"
                            startContent={<Building2 size={14} />}
                            className="!rounded-2xl shadow-glow-sm font-medium"
                            onPress={() => setShowConvertToTenant(true)}>
                            Convert to tenant…
                          </Button>
                        </section>
                      )}

                      {/* Danger zone — delete personal workspace -------- */}
                      <section>
                        <h3 className={`${sectionTitle} text-danger`}>
                          Danger zone
                        </h3>
                        <p className="pl-1 mb-3 text-xs leading-relaxed text-default-500">
                          Permanently delete every site, network, Wi-Fi, host,
                          interface, label and cluster in{" "}
                          <span className="text-foreground font-medium">
                            your personal workspace
                          </span>
                          . Your account stays active and any tenant workspaces
                          you belong to are unaffected. This cannot be undone.
                        </p>
                        {personalDeleted && (
                          <p className="text-[11px] text-success mb-2 pl-1">
                            Personal workspace deleted.
                          </p>
                        )}
                        <Button
                          type="button"
                          color="danger"
                          variant="flat"
                          size="sm"
                          startContent={<Trash2 size={14} />}
                          className="!rounded-2xl font-medium"
                          isLoading={deletePersonalMutation.isPending}
                          onPress={() => setShowDeletePersonalConfirm(true)}>
                          Delete personal workspace
                        </Button>
                      </section>
                    </div>
                  </div>
                </Tab>
              </Tabs>
            </ModalBody>

            <ModalFooter className="flex justify-between gap-2 pt-3">
              <Button
                variant="light"
                color="danger"
                size="sm"
                className="!rounded-2xl"
                startContent={<LogOut size={14} />}
                onPress={onSignOut}>
                Sign out
              </Button>
              <Button
                variant="light"
                size="sm"
                className="!rounded-2xl"
                onPress={close}>
                Done
              </Button>
            </ModalFooter>
          </>
        )}
      </ModalContent>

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
    </Modal>
  );
}
