import { type ReactNode, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Trans, useTranslation } from "react-i18next";
import { Chip, Popover, Pressable, toast } from "@heroui/react";
import { HexColorInput, HexColorPicker } from "react-colorful";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Building2,
  Check,
  CloudOff,
  Database,
  Download,
  Key,
  LogOut,
  Monitor,
  Moon,
  Palette,
  ShieldCheck,
  Sun,
  Trash2,
  Upload,
  User as UserIcon,
  Settings,
  User,
} from "lucide-react";

import { useAuth } from "@/auth/AuthContext";
import { useTenant } from "@/auth/TenantContext";
import {
  changePassword,
  updateUser,
} from "@/api/endpoints/users";
import { WifiVaultSection } from "@/components/wifis/WifiVaultSection";
import { usePasswordPolicy, type PolicyCheck } from "@/auth/passwordPolicy";
import { importAll } from "@/api/endpoints/transfer";
import { deletePersonalWorkspace } from "@/api/endpoints/workspace";
import { ConvertToTenantModal } from "@/components/layout/ConvertToTenantModal";
import { DeleteAccountSection } from "@/components/settings/DeleteAccountSection";
import { EmailConfirmation } from "@/components/settings/EmailConfirmation";
import { ApiTokensSection } from "@/components/settings/ApiTokensSection";
import { LanguageSection } from "@/components/settings/LanguageSection";
import { OfflineCopySection } from "@/components/settings/OfflineCopySection";
import { MfaSection } from "@/components/settings/MfaSection";
import { PasskeysSection } from "@/components/settings/PasskeysSection";
import {
  type SettingsTab,
  SettingsPanel,
  SettingsTabs,
  settingsModalClassName,
} from "@/components/settings/SettingsTabs";
import { PasswordChecklist } from "@/components/auth/PasswordChecklist";
import { RevealPasswordButton } from "@/components/auth/PasswordFields";
import { ApiError } from "@/api/client";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import {
  ACCENT_PRESETS,
  type AccentColor,
  type ThemePreference,
  useTheme,
} from "@/theme/ThemeContext";
import { Segmented } from "@/components/common/Segmented";
import { downloadExport } from "@/lib/downloadExport";
import { IMPORT_ACCEPT } from "@/lib/importFile";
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

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

// Each tab is a column of hairline boxes (ModalSection): the eyebrow is the
// box's heading only, field labels are the shared `fieldLabel`. Security
// (password + two-factor) exists only for local accounts: in OIDC mode the
// IdP owns both.
const TABS = [
  { id: "profile", label: "tabs.profile", icon: UserIcon },
  { id: "security", label: "tabs.security", icon: ShieldCheck },
  { id: "api-token", label: "tabs.apiTokens", icon: Key },
  { id: "appearance", label: "tabs.appearance", icon: Palette },
  { id: "offline", label: "tabs.offline", icon: CloudOff },
  { id: "data", label: "tabs.data", icon: Database },
] as const;

const WORKSPACE_ROLE_LABEL: Record<string, "roles.admin" | "roles.manager" | "roles.viewer"> = {
  admin: "roles.admin",
  manager: "roles.manager",
  viewer: "roles.viewer",
};

// ThemeContext keeps the English name as the stored identifier.
const ACCENT_LABEL = {
  Violet: "appearance.accents.violet",
  Indigo: "appearance.accents.indigo",
  Blue: "appearance.accents.blue",
  Cyan: "appearance.accents.cyan",
  Teal: "appearance.accents.teal",
  Green: "appearance.accents.green",
  Amber: "appearance.accents.amber",
  Pink: "appearance.accents.pink",
  Rose: "appearance.accents.rose",
  Custom: "appearance.accents.custom",
} as const;

export function SettingsModal({
  isOpen,
  onClose,
}: SettingsModalProps) {
  const { t } = useTranslation(["settings", "common"]);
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
  const managedSettingTooltip = t("managed");
  const accentName = (a: AccentColor) => {
    const key = ACCENT_LABEL[a.name as keyof typeof ACCENT_LABEL];
    return key ? t(key) : a.name;
  };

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
      setDataError(null);
      setImportResult(null);
      setPendingImport(null);
      setShowDeletePersonalConfirm(false);
      setPersonalDeleted(false);
      setShowConvertToTenant(false);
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
      return updateUser(user.id, updates);
    },
    onSuccess: async (saved) => {
      await refresh();
      // A new address waits for its link (#614): the field shows the one in use.
      if (saved) setEmail(saved.email ?? "");
      setAccountError(null);
      setEmailPassword("");
      setAccountSaved(true);
      setTimeout(() => setAccountSaved(false), 1500);
    },
    onError: (err) => {
      setAccountSaved(false);
      if (err instanceof ApiError && err.code === "username_taken") {
        setAccountError(t("profile.usernameTaken"));
      } else if (err instanceof ApiError && err.status === 422) {
        setAccountError(err.code === "email_required" ? err.message : t("profile.invalidEmail"));
      } else if (err instanceof ApiError && err.status === 403) {
        // The server says which: managed by the IdP, or the current
        // password missing / wrong (#306).
        setAccountError(err.message || managedSettingTooltip);
      } else {
        setAccountError(err instanceof Error ? err.message : t("updateFailed"));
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
          ? t("workspace.notMember")
          : err instanceof Error
            ? err.message
            : t("updateFailed"),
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
      ? t("workspace.joinFirst")
      : !personalEmpty
        ? t("personalHoldsData")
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
          ? t("personalHoldsData")
          : err instanceof Error
            ? err.message
            : t("updateFailed"),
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
          err instanceof Error ? err.message : t("profile.avatarFailed"),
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
      setAvatarError(t("profile.pickImage"));
      return;
    }
    // 5 MB is a generous pre-resize ceiling — the canvas pipeline
    // would otherwise allocate a huge ImageData buffer on big images.
    if (file.size > 5 * 1024 * 1024) {
      setAvatarError(t("profile.imageTooLarge"));
      return;
    }
    try {
      const base64 = await fileToResizedAvatar(file);
      avatarMutation.mutate(base64);
    } catch {
      setAvatarError(t("profile.imageUnreadable"));
    }
  };

  // ---- Password policy ------------------------------------------------
  const policy = usePasswordPolicy(newPassword, showPasswordSection);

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
    ...policy.checks,
    ...(confirmPassword.length > 0
      ? [{ label: t("password.match"), ok: passwordsMatch }]
      : []),
  ];
  const passwordBlocker = !oldPassword
    ? t("password.blockerCurrent")
    : !newPassword || !confirmPassword
      ? t("password.blockerTwice")
      : !policy.satisfied
        ? t("password.blockerPolicy")
        : !passwordsMatch
          ? t("password.blockerMismatch")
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
    // A password change signs every session out, this one included (#415):
    // back to the sign-in page, then say why. The toast comes AFTER the
    // sign-out: while the session ends the providers above re-render, and a
    // toast queued before would go with them.
    onSuccess: async () => {
      setPasswordError(null);
      setOldPassword("");
      setNewPassword("");
      setConfirmPassword("");
      await onSignOut();
      toast.success(t("password.changedSignIn"));
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === "old_password_incorrect") {
        setPasswordError(t("password.oldIncorrect"));
      } else if (err instanceof ApiError && err.status === 400) {
        // Policy rejection: backend returns
        // {detail: {message, errors: [...]}}
        // The policy's rules, already in the user's language (#332).
        if (err.code === "password_policy") {
          setPasswordError(err.message);
        } else {
          setPasswordError(
            err instanceof Error ? err.message : t("password.changeFailed"),
          );
        }
      } else {
        setPasswordError(
          err instanceof Error ? err.message : t("password.changeFailed"),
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
      await downloadExport(null);
    } catch (err) {
      setDataError(err instanceof Error ? err.message : t("data.exportFailed"));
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
        throw new Error(t("data.notJsonObject"));
      }
      const schema = (parsed as { $schema?: unknown }).$schema;
      if (schema !== "ipmaze-export-v1") {
        throw new Error(t("data.badSchema", { got: String(schema) }));
      }
      setPendingImport(parsed);
    } catch (err) {
      setDataError(
        err instanceof SyntaxError
          ? t("data.notJsonObject")
          : err instanceof Error ? err.message : t("data.unreadable"),
      );
    }
  };

  const importMutation = useMutation({
    meta: { errorToast: false }, // shown under its own section (#287)
    mutationFn: async () => {
      if (!pendingImport) throw new Error(t("data.noImportStaged"));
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
        setDataError(t("data.importFailed"));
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
        err instanceof Error ? err.message : t("data.deleteFailed"),
      );
    },
  });

  const onPasswordSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordError(null);
    if (newPassword.length < 1) {
      setPasswordError(t("password.newRequired"));
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError(t("password.newMismatch"));
      return;
    }
    passwordMutation.mutate();
  };

  const emailChanged = user !== null && email.trim() !== (user.email ?? "");
  const emailNeedsPassword = emailChanged && showPasswordSection;
  // #585: an email can be changed, never removed.
  const emailRequired = config?.email_required === true;
  const emailRemoved = emailRequired && !!user?.email && email.trim() === "";
  const accountChanged =
    user !== null &&
    (username.trim() !== user.username ||
      fullName.trim() !== (user.full_name ?? "") ||
      emailChanged);

  const onSignOut = async () => {
    if (!(await logout())) return;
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
        size="lg"
        className={settingsModalClassName}
      >
        {(close) => (
          <>
            <ModalHeader icon={Settings} title={t("common:entities.settings")} />

            <ModalBody className="py-4">
              <SettingsTabs
                label={t("tabs.label")}
                tabs={TABS.filter(
                  (tab) =>
                    (showPasswordSection || tab.id !== "security") &&
                    // Data is all about Personal (#294).
                    (!personalHidden || tab.id !== "data"),
                ).map((tab): SettingsTab => ({ ...tab, label: t(tab.label) }))}
                selectedKey={selectedTab}
                onSelectionChange={setSelectedTab}>
                {/* ============================ PROFILE ============================ */}
                <SettingsPanel id="profile">
                  {/* Profile -------------------------------------------- */}
                  <ModalSection icon={User} title={t("profile.title")}>

                    {/* Avatar + form fields on one row. The avatar itself
                        is the upload affordance — hover/focus shows an
                        "Upload" overlay + a small × badge (when an avatar
                        exists) to remove. */}
                    <div className="flex items-center gap-4">
                      {withManagedTooltip(
                        <div
                          role="button"
                          tabIndex={profileEditingAllowed ? 0 : -1}
                          aria-label={t("profile.changeAvatar")}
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
                                {avatarMutation.isPending ? "…" : t("profile.upload")}
                              </span>
                            </div>
                          )}

                          {/* Remove badge — only when an avatar is set.
                              stopPropagation so clicking × doesn't open
                              the file picker right after clearing. */}
                          {user?.avatar_base64 && profileEditingAllowed && (
                            <button
                              type="button"
                              aria-label={t("profile.removeAvatar")}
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
                            {t("profile.username")}
                          </label>
                          {withManagedTooltip(
                            <TextInput
                              id="settings-username"
                              aria-label={t("profile.username")}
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
                            {t("profile.displayName")}
                          </label>
                          {withManagedTooltip(
                            <TextInput
                              id="settings-fullname"
                              aria-label={t("profile.displayName")}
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
                            {t("profile.email")}
                          </label>
                          {withManagedTooltip(
                            <TextInput
                              id="settings-email"
                              aria-label={t("profile.email")}
                              type="email"
                              value={email}
                              onValueChange={setEmail}
                              isDisabled={!profileEditingAllowed}
                              size="sm"
                              autoCapitalize="off"
                              autoCorrect="off"
                              spellCheck="false"
                              isInvalid={emailRemoved}
                              // An invalid field shows this in place of the description.
                              errorMessage={
                                emailRemoved ? t("profile.emailRequiredHint") : undefined
                              }
                              description={t(
                                emailRequired
                                  ? "profile.emailRequiredHint"
                                  : "profile.emailHint",
                              )}
                            />,
                          )}
                          {showPasswordSection && <EmailConfirmation />}
                        </div>
                        {emailNeedsPassword && !emailRemoved && (
                          <div className="sm:col-span-2">
                            <label
                              htmlFor="settings-email-password"
                              className={fieldLabel}>
                              {t("profile.currentPassword")}
                            </label>
                            <TextInput
                              id="settings-email-password"
                              aria-label={t("profile.currentPassword")}
                              type="password"
                              value={emailPassword}
                              onValueChange={setEmailPassword}
                              size="sm"
                              autoComplete="current-password"
                              description={t("profile.emailPasswordHint")}
                            />
                          </div>
                        )}
                      </div>
                    </div>
                    {showManagedProfileNotice && (
                      <p className="text-[11px] text-default-500">
                        {t("managedNotice")}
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
                            !accountChanged ||
                            emailRemoved ||
                            (emailNeedsPassword && !emailPassword)
                          }
                          onPress={() => accountMutation.mutate()}
                          startContent={
                            accountSaved ? <Check size={14} /> : undefined
                          }>
                          {accountSaved ? t("profile.saved") : t("profile.saveChanges")}
                        </Button>
                      </div>
                    )}
                  </ModalSection>

                  {/* Default workspace --------------------------------- */}
                  <ModalSection icon={Building2} title={t("workspace.title")}>
                    <p className="-mt-2 text-xs leading-relaxed text-default-500">
                      {t("workspace.hint")}
                    </p>
                    <SelectInput
                      aria-label={t("workspace.title")}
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
                        <SelectItem id="personal" textValue={t("common:entities.personal")}>
                          {t("common:entities.personal")}
                        </SelectItem>
                      )}
                      {tenants.map((tn) => (
                        <SelectItem
                          key={tn.id}
                          id={tn.id}
                          textValue={tn.name}
                          endContent={
                            <Chip
                              size="sm"
                              variant="soft"
                              color={tn.role === "viewer" ? "default" : "accent"}
                              className="rounded-full">
                              <Chip.Label className="text-[10px] font-medium">
                                {tn.role in WORKSPACE_ROLE_LABEL
                                  ? t(WORKSPACE_ROLE_LABEL[tn.role])
                                  : tn.role}
                              </Chip.Label>
                            </Chip>
                          }>
                          {tn.name}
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
                          {t("workspace.showPersonal")}
                        </span>
                        <span className="text-xs text-default-400">
                          {!personalHidden && hideBlocked
                            ? hideBlocked
                            : t("workspace.showPersonalHint")}
                        </span>
                      </span>
                    </ToggleSwitch>
                    {workspaceError && (
                      <p className="text-[11px] text-danger">
                        {workspaceError}
                      </p>
                    )}
                  </ModalSection>

                  <DeleteAccountSection />
                </SettingsPanel>

                {/* =========================== SECURITY =========================== */}
                {showPasswordSection && (
                  <SettingsPanel id="security">
                    <ModalSection icon={Key} title={t("password.title")}>
                      <form
                        onSubmit={onPasswordSubmit}
                        className="space-y-2.5">
                        <div>
                          <label
                            htmlFor="old-password"
                            className={fieldLabel}>
                            {t("password.current")}
                          </label>
                          <TextInput
                            id="old-password"
                            type={showPw ? "text" : "password"}
                            value={oldPassword}
                            onValueChange={setOldPassword}
                            size="sm"
                            autoComplete="current-password"
                            endContent={<RevealPasswordButton shown={showPw} onToggle={() => setShowPw((v) => !v)} />}
                          />
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <div>
                            <label
                              htmlFor="new-password"
                              className={fieldLabel}>
                              {t("password.new")}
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
                              {t("password.confirm")}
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
                          breachCheck={policy.breachCheck}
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
                              !policy.satisfied ||
                              !passwordsMatch
                            }>
                            {t("password.update")}
                          </Button>
                        </div>
                      </form>
                    </ModalSection>

                    <MfaSection />

                    <PasskeysSection />
                  </SettingsPanel>
                )}

                {/* =========================== API TOKENS (#319) ==================== */}
                <SettingsPanel id="api-token">
                  <ApiTokensSection />
                </SettingsPanel>

                {/* ========================= APPEARANCE ========================= */}
                <SettingsPanel id="appearance">
                  <LanguageSection />
                  {/* Theme ---------------------------------------------- */}
                  <ModalSection icon={Monitor} title={t("appearance.theme")}>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <p className="text-xs leading-relaxed text-default-500">
                        {preference === "system"
                          ? isDark
                            ? t("appearance.followsDark")
                            : t("appearance.followsLight")
                          : preference === "dark"
                            ? t("appearance.alwaysDark")
                            : t("appearance.alwaysLight")}
                      </p>
                      <Segmented<ThemePreference>
                        label={t("appearance.theme")}
                        value={preference}
                        onChange={setPreference}
                        options={[
                          {
                            id: "light",
                            label: t("appearance.light"),
                            icon: <Sun size={14} strokeWidth={1.75} />,
                          },
                          {
                            id: "dark",
                            label: t("appearance.dark"),
                            icon: <Moon size={14} strokeWidth={1.75} />,
                          },
                          {
                            id: "system",
                            label: t("appearance.system"),
                            icon: <Monitor size={14} strokeWidth={1.75} />,
                          },
                        ]}
                      />
                    </div>
                  </ModalSection>

                  {/* Accent --------------------------------------------- */}
                  <ModalSection icon={Palette} title={t("appearance.accent")}>
                    <p className="-mt-2 text-xs text-default-500 leading-relaxed">
                      {t("appearance.accentHint")}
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
                            aria-label={accentName(preset)}
                            title={accentName(preset)}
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
                            aria-label={t("appearance.customColor")}
                            title={t("appearance.accents.custom")}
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
                            aria-label={t("appearance.customAccent")}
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
                                {t("appearance.hex")}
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
                      <Trans
                        t={t}
                        i18nKey="appearance.selected"
                        values={{ name: accentName(accent), hex: accent.hex.toUpperCase() }}
                        components={{ b: <span className="font-medium text-foreground" /> }}
                      />
                    </p>
                  </ModalSection>
                </SettingsPanel>

                {/* ============================ OFFLINE =========================== */}
                <SettingsPanel id="offline">
                  <OfflineCopySection />
                </SettingsPanel>

                {/* ============================= DATA ============================= */}
                {!personalHidden && (
                <SettingsPanel id="data">
                  <ModalSection icon={Database} title={t("data.backupTitle")}>
                    <p className="-mt-2 text-xs leading-relaxed text-default-500">
                      <Trans
                        t={t}
                        i18nKey="data.backupHint"
                        components={{
                          b: <span className="text-foreground font-medium" />,
                          danger: <span className="text-danger" />,
                        }}
                      />
                    </p>

                    {dataError && (
                      <p className="text-[11px] text-danger">
                        {dataError}
                      </p>
                    )}
                    {importResult && (
                      <p className="text-[11px] text-success">
                        {t("data.imported", {
                          sites: importResult.sites,
                          wifis: importResult.wifis,
                          labels: importResult.labels,
                          clusters: importResult.clusters,
                          networks: importResult.networks,
                          hosts: importResult.hosts,
                          interfaces: importResult.interfaces,
                          vips: importResult.vips,
                        })}
                      </p>
                    )}
                    {importResult && importResult.warnings.length > 0 && (
                      <ul
                        aria-label={t("data.importWarnings")}
                        className="rounded-lg bg-warning/10 border border-warning/25 px-3 py-2 text-[11px] text-warning space-y-1"
                      >
                        {importResult.warnings.map((w) => (
                          <li key={w}>{w}</li>
                        ))}
                      </ul>
                    )}

                    <div className="flex flex-wrap justify-end gap-2">
                      {/* The Data tab's one primary. */}
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        startContent={<Download size={14} />}
                        className="font-medium"
                        isLoading={isExporting}
                        onPress={onExport}>
                        {t("data.export")}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        startContent={<Upload size={14} />}
                        className="font-medium"
                        isDisabled={importMutation.isPending}
                        onPress={() => fileInputRef.current?.click()}>
                        {t("data.import")}
                      </Button>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept={IMPORT_ACCEPT}
                        hidden
                        onChange={onFileSelected}
                      />
                    </div>
                  </ModalSection>

                  {/* Convert to tenant (personal scope only) -------- */}
                  {activeTenantId === null && (
                    <ModalSection icon={Building2} title={t("data.convertTitle")}>
                      <div className="flex flex-wrap items-center justify-between gap-3">
                      <p className="min-w-0 flex-1 basis-56 text-xs leading-relaxed text-default-500">
                        {t("data.convertHint")}
                      </p>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        startContent={<Building2 size={14} />}
                        className="ml-auto font-medium"
                        onPress={() => setShowConvertToTenant(true)}>
                        {t("data.convert")}
                      </Button>
                      </div>
                    </ModalSection>
                  )}

                  {/* Wi-Fi passwords, end-to-end encrypted (#351) --- */}
                  <WifiVaultSection tenant={null} />

                  {/* Danger zone — delete personal workspace -------- */}
                  <ModalSection icon={Trash2} title={t("data.dangerTitle")}>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="min-w-0 flex-1 basis-56 text-xs leading-relaxed text-default-500">
                      <Trans
                        t={t}
                        i18nKey="data.dangerHint"
                        components={{ b: <span className="text-foreground font-medium" /> }}
                      />
                    </p>
                    <Button
                      type="button"
                      variant="danger-soft"
                      size="sm"
                      startContent={<Trash2 size={14} />}
                      className="ml-auto font-medium"
                      isLoading={deletePersonalMutation.isPending}
                      onPress={() => setShowDeletePersonalConfirm(true)}>
                      {t("data.deletePersonal")}
                    </Button>
                    </div>
                    {personalDeleted && (
                      <p className="text-[11px] text-success">
                        {t("data.personalDeleted")}
                      </p>
                    )}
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
                {t("signOut")}
              </Button>
              <Button variant="outline" size="sm" onPress={close}>
                {t("common:actions.done")}
              </Button>
            </ModalFooter>
          </>
        )}
      </Modal>

      <ConfirmDialog
        isOpen={pendingImport !== null}
        onClose={() => setPendingImport(null)}
        onConfirm={() => importMutation.mutate()}
        title={t("data.replaceTitle")}
        description={
          <Trans
            t={t}
            i18nKey="data.replaceBody"
            components={{ b: <span className="font-medium text-foreground" /> }}
          />
        }
        confirmLabel={t("data.replaceConfirm")}
        cancelLabel={t("common:actions.cancel")}
        variant="danger"
        icon={<Upload size={18} strokeWidth={2} />}
        isLoading={importMutation.isPending}
      />

      <ConfirmDialog
        isOpen={showDeletePersonalConfirm}
        onClose={() => setShowDeletePersonalConfirm(false)}
        onConfirm={() => deletePersonalMutation.mutate()}
        title={t("data.deleteTitle")}
        description={
          <Trans
            t={t}
            i18nKey="data.deleteBody"
            components={{ b: <span className="text-foreground font-medium" /> }}
          />
        }
        confirmLabel={t("data.deleteConfirm")}
        cancelLabel={t("common:actions.cancel")}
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
