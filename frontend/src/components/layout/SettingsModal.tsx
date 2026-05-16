import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Button,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Switch,
} from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  Copy,
  Database,
  Download,
  Eye,
  EyeOff,
  Key,
  LogOut,
  Moon,
  RotateCw,
  Sun,
  Trash2,
  Upload,
  X,
} from "lucide-react";

import { useAuth } from "@/auth/AuthContext";
import {
  changePassword,
  getApiToken,
  resetApiToken,
  revokeApiToken,
  updateUser,
} from "@/api/endpoints/users";
import { getPasswordPolicy } from "@/api/endpoints/auth";
import { allOk, checkPassword } from "@/auth/passwordPolicy";
import { exportAll, importAll } from "@/api/endpoints/transfer";
import { ApiError } from "@/api/client";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ACCENT_PRESETS, useTheme } from "@/theme/ThemeContext";

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  isDark: boolean;
  onThemeChange: (isDark: boolean) => void;
}

const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1 mb-1.5";

const inputClassNames = {
  inputWrapper:
    "bg-foreground/[0.03] border-foreground/[0.08] data-[hover=true]:border-foreground/[0.15] group-data-[focus=true]:border-primary/70 group-data-[focus=true]:bg-foreground/[0.05] data-[focus-visible=true]:!ring-0 data-[focus-visible=true]:!ring-offset-0 shadow-none",
  input: "text-sm placeholder:text-default-500",
};

const sectionTitle =
  "text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1 mb-3";

export function SettingsModal({
  isOpen,
  onClose,
  isDark,
  onThemeChange,
}: SettingsModalProps) {
  const { user, refresh, logout, config } = useAuth();
  const { accent, setAccent } = useTheme();
  // In OIDC mode the IdP owns passwords — the change-password section is
  // removed entirely. The account section (username + display name) stays
  // since users may still want to tweak their local metadata.
  const showPasswordSection = config?.mode !== "oidc";
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  // Account state
  const [username, setUsername] = useState(user?.username ?? "");
  const [fullName, setFullName] = useState(user?.full_name ?? "");
  const [accountError, setAccountError] = useState<string | null>(null);
  const [accountSuccess, setAccountSuccess] = useState(false);

  // Password state
  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordSuccess, setPasswordSuccess] = useState(false);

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
  } | null>(null);
  // Holds a parsed-but-not-yet-confirmed import document (post file pick,
  // pre user confirmation in the destructive-action dialog).
  const [pendingImport, setPendingImport] = useState<unknown>(null);

  // API token state
  const [showToken, setShowToken] = useState(false);
  const [tokenCopied, setTokenCopied] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [showResetTokenConfirm, setShowResetTokenConfirm] = useState(false);
  const [showRevokeTokenConfirm, setShowRevokeTokenConfirm] = useState(false);

  // Reset forms when modal opens
  useEffect(() => {
    if (isOpen && user) {
      setUsername(user.username);
      setFullName(user.full_name ?? "");
      setAccountError(null);
      setAccountSuccess(false);
      setOldPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordError(null);
      setPasswordSuccess(false);
      setDataError(null);
      setImportResult(null);
      setPendingImport(null);
      setShowToken(false);
      setTokenCopied(false);
      setTokenError(null);
      setShowResetTokenConfirm(false);
      setShowRevokeTokenConfirm(false);
    }
  }, [isOpen, user]);

  // ---- API token (load + reset + revoke) -----------------------------
  // Token loads only while the modal is open so a closed modal doesn't
  // hold a stale value in cache. `staleTime: 0` because the value can
  // change underneath us via reset; we explicitly invalidate after each
  // mutation.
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
      // Surface the new value immediately in cleartext so the user can
      // copy it without an extra reveal click.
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
      setTokenError(err instanceof Error ? err.message : "Token revoke failed.");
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

  // Account update
  const accountMutation = useMutation({
    mutationFn: async () => {
      if (!user) return;
      const updates: { username?: string; full_name?: string | null } = {};
      const trimmedUsername = username.trim();
      const trimmedName = fullName.trim();
      if (trimmedUsername !== user.username) updates.username = trimmedUsername;
      if (trimmedName !== (user.full_name ?? "")) {
        updates.full_name = trimmedName === "" ? null : trimmedName;
      }
      if (Object.keys(updates).length === 0) {
        return;
      }
      await updateUser(user.id, updates);
    },
    onSuccess: async () => {
      await refresh();
      setAccountError(null);
      setAccountSuccess(true);
      setTimeout(() => setAccountSuccess(false), 2000);
    },
    onError: (err) => {
      setAccountSuccess(false);
      if (err instanceof ApiError && err.status === 409) {
        setAccountError("Username already taken.");
      } else {
        setAccountError(err instanceof Error ? err.message : "Update failed.");
      }
    },
  });

  // Password policy — same query key as the RegisterPage so the two
  // share one cache entry; staleTime keeps it from re-fetching on every
  // modal open.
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

  // Password change
  const passwordMutation = useMutation({
    mutationFn: async () => {
      await changePassword({
        old_password: oldPassword,
        new_password: newPassword,
      });
    },
    onSuccess: () => {
      setPasswordError(null);
      setPasswordSuccess(true);
      setOldPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setTimeout(() => setPasswordSuccess(false), 2500);
    },
    onError: (err) => {
      setPasswordSuccess(false);
      if (err instanceof ApiError && err.status === 401) {
        setPasswordError("Old password is incorrect.");
      } else if (err instanceof ApiError && err.status === 400) {
        // Policy rejection — backend returns
        // {detail: {message, errors: [...]}}
        const inner = (err.detail as { detail?: unknown } | undefined)
          ?.detail;
        if (
          inner &&
          typeof inner === "object" &&
          Array.isArray((inner as { errors?: unknown }).errors)
        ) {
          setPasswordError(
            ((inner as { errors: string[] }).errors).join(". "),
          );
        } else {
          setPasswordError(
            err instanceof Error ? err.message : "Password change failed.",
          );
        }
      } else {
        setPasswordError(
          err instanceof Error ? err.message : "Password change failed."
        );
      }
    },
  });

  // Export — fetch JSON and trigger a browser download
  const onExport = async () => {
    setDataError(null);
    setImportResult(null);
    setIsExporting(true);
    try {
      const doc = await exportAll();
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
      // Revoke after a tick to give the browser time to start the download.
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (err) {
      setDataError(
        err instanceof Error ? err.message : "Export failed."
      );
    } finally {
      setIsExporting(false);
    }
  };

  // Import — read the picked file, sanity-check, and stage it for confirmation
  const onFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setDataError(null);
    setImportResult(null);
    const file = e.target.files?.[0];
    // Reset the input value so the same file can be re-selected later.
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
            schema
          )}").`
        );
      }
      setPendingImport(parsed);
    } catch (err) {
      setDataError(
        err instanceof Error ? err.message : "Could not read the file."
      );
    }
  };

  const importMutation = useMutation({
    mutationFn: async () => {
      if (!pendingImport) throw new Error("No import staged.");
      return importAll(pendingImport, true);
    },
    onSuccess: (summary) => {
      setImportResult(summary.imported);
      setPendingImport(null);
      // The whole workspace has been replaced — invalidate every server
      // query so the UI immediately reflects the new state.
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
      fullName.trim() !== (user.full_name ?? ""));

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
      size="2xl"
      placement="center"
      scrollBehavior="inside"
      classNames={{
        base: "sm:!rounded-3xl !rounded-none !m-0 sm:my-0 h-dvh sm:h-auto !max-h-dvh sm:!max-h-[calc(100dvh-2rem)] bg-content1/95 border border-foreground/[0.08]",
        wrapper: "items-stretch sm:items-center !p-0 sm:p-4",
        backdrop: "bg-background/70 backdrop-blur-md",
        header: "border-b border-foreground/[0.06]",
        footer: "border-t border-foreground/[0.06]",
        closeButton: "hover:bg-foreground/[0.06]",
      }}
    >
      <ModalContent>
        {(close) => (
          <>
            <ModalHeader className="flex flex-col gap-0.5 pb-4">
              <span className="text-[10px] uppercase tracking-[0.22em] text-primary-300 font-medium">
                Preferences
              </span>
              <span className="text-xl font-semibold tracking-tight">
                Settings
              </span>
            </ModalHeader>

            <ModalBody className="py-5 gap-6 sm:grid sm:grid-cols-2 sm:gap-x-6 sm:gap-y-6">
              {/* Account */}
              <section>
                <h3 className={sectionTitle}>Account</h3>
                <div className="space-y-4 p-4 rounded-2xl bg-foreground/[0.03] border border-foreground/[0.06]">
                  <div>
                    <label htmlFor="settings-username" className={fieldLabel}>
                      Username
                    </label>
                    <Input
                      id="settings-username"
                      aria-label="Username"
                      value={username}
                      onValueChange={setUsername}
                      variant="bordered"
                      radius="md"
                      autoCapitalize="off"
                      autoCorrect="off"
                      spellCheck="false"
                      classNames={inputClassNames}
                    />
                  </div>
                  <div>
                    <label htmlFor="settings-fullname" className={fieldLabel}>
                      Display name
                    </label>
                    <Input
                      id="settings-fullname"
                      aria-label="Display name"
                      value={fullName}
                      onValueChange={setFullName}
                      variant="bordered"
                      radius="md"
                      classNames={inputClassNames}
                    />
                  </div>

                  {accountError && (
                    <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger">
                      {accountError}
                    </div>
                  )}
                  {accountSuccess && (
                    <div className="rounded-lg bg-success/10 border border-success/20 px-3 py-2 text-xs text-success">
                      Account updated.
                    </div>
                  )}

                  <Button
                    color="primary"
                    className="!rounded-2xl font-medium"
                    isLoading={accountMutation.isPending}
                    isDisabled={!accountChanged}
                    onPress={() => accountMutation.mutate()}
                  >
                    Save changes
                  </Button>
                </div>
              </section>

              {/* Change password — hidden in OIDC mode (the IdP owns it) */}
              {showPasswordSection && (
              <section>
                <h3 className={sectionTitle}>Change password</h3>
                <form
                  onSubmit={onPasswordSubmit}
                  className="space-y-4 p-4 rounded-2xl bg-foreground/[0.03] border border-foreground/[0.06]"
                >
                  <div>
                    <label htmlFor="old-password" className={fieldLabel}>
                      Current password
                    </label>
                    <Input
                      id="old-password"
                      type={showPw ? "text" : "password"}
                      value={oldPassword}
                      onValueChange={setOldPassword}
                      variant="bordered"
                      radius="md"
                      autoComplete="current-password"
                      endContent={
                        <button
                          type="button"
                          onClick={() => setShowPw((v) => !v)}
                          className="text-default-400 hover:text-default-200 transition-colors"
                          aria-label={showPw ? "Hide password" : "Show password"}
                        >
                          {showPw ? <EyeOff size={16} /> : <Eye size={16} />}
                        </button>
                      }
                      classNames={inputClassNames}
                    />
                  </div>
                  <div>
                    <label htmlFor="new-password" className={fieldLabel}>
                      New password
                    </label>
                    <Input
                      id="new-password"
                      type={showPw ? "text" : "password"}
                      value={newPassword}
                      onValueChange={setNewPassword}
                      variant="bordered"
                      radius="md"
                      autoComplete="new-password"
                      classNames={inputClassNames}
                    />
                    {policyChecks.length > 0 && (
                      <ul
                        className="mt-2 space-y-1 pl-1"
                        aria-label="Password requirements"
                      >
                        {policyChecks.map((c) => (
                          <li
                            key={c.label}
                            className={`flex items-center gap-1.5 text-[11px] transition-colors ${
                              c.ok ? "text-success" : "text-default-500"
                            }`}
                          >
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
                  </div>
                  <div>
                    <label htmlFor="confirm-password" className={fieldLabel}>
                      Confirm new password
                    </label>
                    <Input
                      id="confirm-password"
                      type={showPw ? "text" : "password"}
                      value={confirmPassword}
                      onValueChange={setConfirmPassword}
                      variant="bordered"
                      radius="md"
                      autoComplete="new-password"
                      classNames={inputClassNames}
                    />
                  </div>

                  {passwordError && (
                    <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger">
                      {passwordError}
                    </div>
                  )}
                  {passwordSuccess && (
                    <div className="rounded-lg bg-success/10 border border-success/20 px-3 py-2 text-xs text-success">
                      Password updated.
                    </div>
                  )}

                  <Button
                    type="submit"
                    color="primary"
                    className="!rounded-2xl font-medium"
                    isLoading={passwordMutation.isPending}
                    isDisabled={
                      !oldPassword ||
                      !newPassword ||
                      !confirmPassword ||
                      !policySatisfied
                    }
                  >
                    Update password
                  </Button>
                </form>
              </section>
              )}

              {/* Appearance */}
              <section>
                <h3 className={sectionTitle}>Appearance</h3>
                <div className="flex items-center justify-between gap-4 p-4 rounded-2xl bg-foreground/[0.03] border border-foreground/[0.06]">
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
              </section>

              {/* Accent — base color → palette → CSS vars → applied
                  app-wide. Persisted in localStorage (`ipmaze.accent`). */}
              <section>
                <h3 className={sectionTitle}>Accent color</h3>
                <div className="space-y-4 p-4 rounded-2xl bg-foreground/[0.03] border border-foreground/[0.06]">
                  <p className="text-xs text-default-500 leading-relaxed">
                    Pick a base color. The app generates a matching
                    palette and applies it everywhere.
                  </p>
                  <div className="flex flex-wrap gap-2.5">
                    {ACCENT_PRESETS.map((preset) => {
                      const selected =
                        preset.hex.toLowerCase() === accent.hex.toLowerCase();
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
                    <label
                      className="w-8 h-8 rounded-full cursor-pointer ring-1 ring-foreground/10 hover:scale-110 transition-transform flex items-center justify-center text-default-500"
                      title="Custom"
                      style={{
                        background:
                          "conic-gradient(from 0deg, #ef4444, #f59e0b, #10b981, #06b6d4, #6366f1, #ec4899, #ef4444)",
                      }}
                    >
                      <input
                        type="color"
                        value={accent.hex}
                        onChange={(e) =>
                          setAccent({ name: "Custom", hex: e.target.value })
                        }
                        className="opacity-0 w-0 h-0"
                      />
                    </label>
                  </div>
                  <p className="text-[10px] text-default-500">
                    Selected:{" "}
                    <span className="font-medium text-foreground">
                      {accent.name}
                    </span>{" "}
                    ({accent.hex.toUpperCase()})
                  </p>
                </div>
              </section>

              {/* Sign out */}
              <section>
                <h3 className={sectionTitle}>Session</h3>
                <button
                  type="button"
                  onClick={onSignOut}
                  className="w-full flex items-center justify-between gap-3 p-4 rounded-2xl bg-foreground/[0.03] border border-foreground/[0.06] hover:bg-danger/[0.08] hover:border-danger/30 transition-colors group text-left"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-xl bg-foreground/[0.04] border border-foreground/[0.06] flex items-center justify-center text-default-500 group-hover:text-danger group-hover:border-danger/30 transition-colors">
                      <LogOut size={16} strokeWidth={1.75} />
                    </div>
                    <div className="leading-tight">
                      <p className="text-sm font-medium group-hover:text-danger transition-colors">
                        Sign out
                      </p>
                      <p className="text-xs text-default-500 mt-0.5">
                        End your current session
                      </p>
                    </div>
                  </div>
                </button>
              </section>

              {/* API token — full-width row spanning both grid columns.
                  Lets the user grab a static Bearer token for scripts /
                  CLIs without going through the cookie/JWT login flow. */}
              <section className="sm:col-span-2">
                <h3 className={sectionTitle}>API token</h3>
                <div className="p-4 rounded-2xl bg-foreground/[0.03] border border-foreground/[0.06] space-y-4">
                  <div className="flex items-start gap-3">
                    <div className="w-9 h-9 rounded-xl bg-foreground/[0.04] border border-foreground/[0.06] flex items-center justify-center text-default-500 shrink-0">
                      <Key size={16} strokeWidth={1.75} />
                    </div>
                    <div className="leading-tight">
                      <p className="text-sm font-medium">Static API token</p>
                      <p className="text-xs text-default-500 mt-0.5 leading-relaxed">
                        Use this token in the{" "}
                        <code className="font-mono text-default-400">
                          Authorization: Bearer
                        </code>{" "}
                        header to call the IPMaze API from scripts and CLIs
                        without logging in. Resetting issues a new value and
                        breaks any client still using the old one.
                      </p>
                    </div>
                  </div>

                  {tokenError && (
                    <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger">
                      {tokenError}
                    </div>
                  )}

                  {tokenQuery.isLoading ? (
                    <div className="text-xs text-default-500 italic">
                      Loading token…
                    </div>
                  ) : tokenQuery.data?.token ? (
                    <>
                      <Input
                        aria-label="API token"
                        value={tokenQuery.data.token}
                        type={showToken ? "text" : "password"}
                        readOnly
                        variant="bordered"
                        radius="md"
                        classNames={{
                          inputWrapper: inputClassNames.inputWrapper,
                          input:
                            "text-xs font-mono tracking-tight placeholder:text-default-500",
                        }}
                        endContent={
                          <button
                            type="button"
                            onClick={() => setShowToken((v) => !v)}
                            className="text-default-400 hover:text-default-200 transition-colors"
                            aria-label={
                              showToken ? "Hide token" : "Show token"
                            }
                          >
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
                        size="lg"
                        className="!rounded-2xl w-full font-medium"
                        isDisabled={!tokenQuery.data?.token}
                        startContent={
                          tokenCopied ? (
                            <Check size={16} />
                          ) : (
                            <Copy size={16} />
                          )
                        }
                        onPress={onCopyToken}
                      >
                        {tokenCopied ? "Copied!" : "Copy token"}
                      </Button>

                      <div className="flex flex-col sm:flex-row gap-2">
                        <Button
                          type="button"
                          variant="flat"
                          color="warning"
                          startContent={<RotateCw size={14} />}
                          className="!rounded-2xl font-medium"
                          isLoading={resetTokenMutation.isPending}
                          onPress={() => setShowResetTokenConfirm(true)}
                        >
                          Reset token
                        </Button>
                        <Button
                          type="button"
                          variant="light"
                          color="danger"
                          size="sm"
                          startContent={<Trash2 size={14} />}
                          className="!rounded-2xl font-medium"
                          isLoading={revokeTokenMutation.isPending}
                          onPress={() => setShowRevokeTokenConfirm(true)}
                        >
                          Revoke
                        </Button>
                      </div>
                    </>
                  ) : (
                    <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                      <p className="text-xs text-default-500 italic">
                        No token generated yet.
                      </p>
                      <Button
                        type="button"
                        color="primary"
                        variant="flat"
                        startContent={<Key size={14} />}
                        className="!rounded-2xl font-medium"
                        isLoading={resetTokenMutation.isPending}
                        onPress={() => resetTokenMutation.mutate()}
                      >
                        Generate token
                      </Button>
                    </div>
                  )}
                </div>
              </section>

              {/* Data — full-width row spanning both grid columns */}
              <section className="sm:col-span-2">
                <h3 className={sectionTitle}>Data</h3>
                <div className="p-4 rounded-2xl bg-foreground/[0.03] border border-foreground/[0.06] space-y-4">
                  <div className="flex items-start gap-3">
                    <div className="w-9 h-9 rounded-xl bg-foreground/[0.04] border border-foreground/[0.06] flex items-center justify-center text-default-500 shrink-0">
                      <Database size={16} strokeWidth={1.75} />
                    </div>
                    <div className="leading-tight">
                      <p className="text-sm font-medium">Export &amp; Import</p>
                      <p className="text-xs text-default-500 mt-0.5 leading-relaxed">
                        Download a JSON snapshot of every site, network,
                        Wi-Fi, host, interface and label you own. Importing
                        a file{" "}
                        <span className="text-danger">replaces everything</span>{" "}
                        in your workspace — the file contains no real IDs, so
                        you can safely share or move it between accounts.
                      </p>
                    </div>
                  </div>

                  {dataError && (
                    <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger">
                      {dataError}
                    </div>
                  )}
                  {importResult && (
                    <div className="rounded-lg bg-success/10 border border-success/20 px-3 py-2 text-xs text-success">
                      Imported {importResult.sites} sites, {importResult.wifis}{" "}
                      Wi-Fi, {importResult.labels} labels,{" "}
                      {importResult.clusters} clusters,{" "}
                      {importResult.networks} networks, {importResult.hosts}{" "}
                      hosts, {importResult.interfaces} interfaces,{" "}
                      {importResult.vips} VIPs.
                    </div>
                  )}

                  <div className="flex flex-col sm:flex-row gap-2">
                    <Button
                      type="button"
                      color="primary"
                      variant="flat"
                      startContent={<Download size={14} />}
                      className="!rounded-2xl font-medium"
                      isLoading={isExporting}
                      onPress={onExport}
                    >
                      Export to JSON
                    </Button>
                    <Button
                      type="button"
                      variant="bordered"
                      startContent={<Upload size={14} />}
                      className="!rounded-2xl font-medium"
                      isDisabled={importMutation.isPending}
                      onPress={() => fileInputRef.current?.click()}
                    >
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
                </div>
              </section>
            </ModalBody>

            <ModalFooter className="pt-4">
              <Button
                variant="light"
                className="!rounded-2xl"
                onPress={close}
              >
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
            This will <span className="text-foreground font-medium">permanently delete</span>{" "}
            every site, network, Wi-Fi, host, interface and label you currently
            own, and replace them with the contents of the imported file.
            This action cannot be undone.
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
            Any scripts using the current token will stop working as soon as
            the new one is issued. This cannot be undone.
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
            Any scripts using this token will stop working immediately. You
            can generate a new one later.
          </>
        }
        confirmLabel="Revoke"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={revokeTokenMutation.isPending}
      />
    </Modal>
  );
}
