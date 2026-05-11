import { useEffect, useState } from "react";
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
import { useMutation } from "@tanstack/react-query";
import { Eye, EyeOff, LogOut, Moon, Sun } from "lucide-react";

import { useAuth } from "@/auth/AuthContext";
import { changePassword, updateUser } from "@/api/endpoints/users";
import { ApiError } from "@/api/client";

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
  const { user, refresh, logout } = useAuth();
  const navigate = useNavigate();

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
    }
  }, [isOpen, user]);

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
      } else {
        setPasswordError(
          err instanceof Error ? err.message : "Password change failed."
        );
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
                      spellCheck={false}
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

              {/* Change password */}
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
                    isDisabled={!oldPassword || !newPassword || !confirmPassword}
                  >
                    Update password
                  </Button>
                </form>
              </section>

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
    </Modal>
  );
}
