import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { RotateCw, ShieldCheck, ShieldOff } from "lucide-react";

import { useAuth } from "@/auth/AuthContext";
import {
  disableMfa,
  getMfaStatus,
  regenerateRecoveryCodes,
} from "@/api/endpoints/mfa";
import { MfaChallengeModal } from "@/components/settings/MfaChallengeModal";
import { MfaSetupModal } from "@/components/settings/MfaSetupModal";
import { RecoveryCodes } from "@/components/settings/RecoveryCodes";
import { Button } from "@/components/ui/Button";
import { Modal, ModalBody, ModalHeader } from "@/components/ui/Modal";

const sectionTitle =
  "text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1 mb-2";
const dividerSection = "pt-4 mt-4 border-t border-foreground/[0.06]";

/** Settings → Account → Two-factor authentication. Local mode only (the
 *  caller gates on that); status comes from GET /api/users/me/mfa. */
export function MfaSection() {
  const queryClient = useQueryClient();
  const { user, refresh } = useAuth();
  const statusQuery = useQuery({ queryKey: ["mfa-status"], queryFn: getMfaStatus });

  const [setupOpen, setSetupOpen] = useState(false);
  const [disableOpen, setDisableOpen] = useState(false);
  const [regenOpen, setRegenOpen] = useState(false);
  const [newCodes, setNewCodes] = useState<string[] | null>(null);

  // Status + the user's mfa_enabled flag both change with every action.
  const refreshAll = async () => {
    await queryClient.invalidateQueries({ queryKey: ["mfa-status"] });
    await refresh();
  };

  const disableMutation = useMutation({
    mutationFn: async (v: { password: string; code: string }) =>
      disableMfa(v.password, v.code),
    onSuccess: refreshAll,
  });
  const regenMutation = useMutation({
    mutationFn: async (code: string) => regenerateRecoveryCodes(code),
    onSuccess: async (codes) => {
      setNewCodes(codes);
      await refreshAll();
    },
  });

  const status = statusQuery.data;
  const remaining = status?.recovery_codes_remaining ?? 0;
  const lowOnCodes = !!status?.enabled && remaining <= 2;
  // The modals' context line: the account they act on.
  const account = user ? <span className="font-mono">{user.username}</span> : undefined;

  return (
    <section className={dividerSection}>
      <h3 className={sectionTitle}>Two-factor authentication</h3>

      {statusQuery.isLoading ? (
        <p className="text-xs italic text-default-500">Loading…</p>
      ) : statusQuery.isError ? (
        <p className="text-[11px] text-danger pl-1">
          Could not load two-factor status.
        </p>
      ) : status?.enabled ? (
        <div className="space-y-3">
          <div className="flex items-start gap-3 rounded-2xl bg-success/10 border border-success/25 px-4 py-3">
            <ShieldCheck size={18} className="text-success shrink-0 mt-0.5" />
            <div className="leading-tight min-w-0">
              <p className="text-sm font-medium">On</p>
              <p className="text-xs text-default-500 mt-1">
                {status.enabled_at
                  ? `Since ${format(new Date(status.enabled_at), "PP")}. `
                  : ""}
                Signing in asks for a code from your authenticator app.
              </p>
              <p
                className={`text-xs mt-1 ${lowOnCodes ? "text-warning" : "text-default-500"}`}
              >
                {remaining} of 10 recovery codes left
                {lowOnCodes ? " — generate a new set soon." : "."}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="tertiary"
              size="sm"
              startContent={<RotateCw size={12} />}
              className="!rounded-2xl font-medium"
              onPress={() => setRegenOpen(true)}
            >
              Regenerate recovery codes
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              startContent={<ShieldOff size={12} />}
              className="!rounded-2xl font-medium text-danger"
              onPress={() => setDisableOpen(true)}
            >
              Turn off
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-default-500 leading-relaxed pl-1">
            Add a second step to sign-in: a 6-digit code from an authenticator
            app, plus recovery codes in case you lose it.
          </p>
          <Button
            type="button"
            variant="primary"
            size="sm"
            startContent={<ShieldCheck size={14} />}
            className="!rounded-2xl shadow-glow-sm font-medium shrink-0"
            onPress={() => setSetupOpen(true)}
          >
            Set up
          </Button>
        </div>
      )}

      <MfaSetupModal
        isOpen={setupOpen}
        onClose={() => setSetupOpen(false)}
        onEnabled={() => void refreshAll()}
      />

      <MfaChallengeModal
        isOpen={disableOpen}
        onClose={() => setDisableOpen(false)}
        title="Turn off two-factor authentication?"
        context={account}
        description="Your account will be protected by the password alone. Confirm with your password and a current code (a recovery code works too)."
        needsPassword
        allowRecoveryCode
        submitLabel="Turn off"
        submitColor="danger"
        onSubmit={(password, code) => disableMutation.mutateAsync({ password, code })}
      />

      <MfaChallengeModal
        isOpen={regenOpen}
        onClose={() => setRegenOpen(false)}
        title="Generate new recovery codes?"
        context={account}
        description="The 10 codes you have now stop working and a fresh set is shown once. Confirm with a code from your authenticator app."
        submitLabel="Generate"
        onSubmit={async (_password, code) => {
          await regenMutation.mutateAsync(code);
        }}
      />

      <Modal
        isOpen={newCodes !== null}
        onOpenChange={(open) => {
          if (!open) setNewCodes(null);
        }}
        size="md"
        fit
        isDismissable={false}
        isKeyboardDismissDisabled
        hideCloseButton
      >
        <ModalHeader title="Your new recovery codes" context={account} />
        <ModalBody className="py-5">
          {newCodes && (
            <RecoveryCodes codes={newCodes} onDone={() => setNewCodes(null)} />
          )}
        </ModalBody>
      </Modal>
    </section>
  );
}
