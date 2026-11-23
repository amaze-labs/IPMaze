import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { useTranslation } from "react-i18next";
import { RotateCw, ShieldCheck, ShieldOff } from "lucide-react";

import { useAuth } from "@/auth/AuthContext";
import { useTenant } from "@/auth/TenantContext";
import { dateFnsLocale } from "@/lib/dateLocale";
import {
  disableMfa,
  getMfaStatus,
  regenerateRecoveryCodes,
} from "@/api/endpoints/mfa";
import { MfaChallengeModal } from "@/components/settings/MfaChallengeModal";
import { MfaSetupModal } from "@/components/settings/MfaSetupModal";
import { RecoveryCodes } from "@/components/settings/RecoveryCodes";
import { Button } from "@/components/ui/Button";
import {
  Modal,
  ModalBody,
  ModalHeader,
  ModalSection,
} from "@/components/ui/Modal";

/** Settings → Security → Two-factor authentication. Local mode only (the
 *  caller gates on that); status comes from GET /api/users/me/mfa. */
export function MfaSection() {
  const { t } = useTranslation(["settings", "common"]);
  const queryClient = useQueryClient();
  const { user, refresh } = useAuth();
  const { refreshTenants } = useTenant();
  const statusQuery = useQuery({ queryKey: ["mfa-status"], queryFn: getMfaStatus });

  const [setupOpen, setSetupOpen] = useState(false);
  const [disableOpen, setDisableOpen] = useState(false);
  const [regenOpen, setRegenOpen] = useState(false);
  const [newCodes, setNewCodes] = useState<string[] | null>(null);

  // Status + the user's mfa_enabled flag both change with every action, and
  // with them which workspaces a two-factor policy keeps closed (#414).
  const refreshAll = async () => {
    await queryClient.invalidateQueries({ queryKey: ["mfa-status"] });
    await refresh();
    await refreshTenants();
  };

  const disableMutation = useMutation({
    meta: { errorToast: false }, // the code dialog shows it under the code (#287)
    mutationFn: async (v: { password: string; code: string }) =>
      disableMfa(v.password, v.code),
    onSuccess: refreshAll,
  });
  const regenMutation = useMutation({
    meta: { errorToast: false }, // the code dialog shows it under the code (#287)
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
    <ModalSection title={t("mfa.title")}>

      {statusQuery.isLoading ? (
        <p className="text-xs italic text-default-500">{t("common:states.loading")}</p>
      ) : statusQuery.isError ? (
        <p className="text-[11px] text-danger">
          {t("mfa.loadFailed")}
        </p>
      ) : status?.enabled ? (
        <div className="space-y-3">
          <div className="flex items-start gap-3 rounded-2xl bg-success/10 border border-success/25 px-4 py-3">
            <ShieldCheck size={18} className="text-success shrink-0 mt-0.5" />
            <div className="leading-tight min-w-0">
              <p className="text-sm font-medium">{t("mfa.on")}</p>
              <p className="text-xs text-default-500 mt-1">
                {status.enabled_at
                  ? t("mfa.enabledSince", {
                      date: format(new Date(status.enabled_at), "PP", { locale: dateFnsLocale() }),
                    })
                  : t("mfa.enabled")}
              </p>
              <p
                className={`text-xs mt-1 ${lowOnCodes ? "text-warning" : "text-default-500"}`}
              >
                {lowOnCodes
                  ? t("mfa.codesLeftLow", { remaining })
                  : t("mfa.codesLeft", { remaining })}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              startContent={<RotateCw size={12} />}
              className="font-medium"
              onPress={() => setRegenOpen(true)}
            >
              {t("mfa.regenerate")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              startContent={<ShieldOff size={12} />}
              className="font-medium text-danger"
              onPress={() => setDisableOpen(true)}
            >
              {t("mfa.turnOff")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-default-500 leading-relaxed">
            {t("mfa.offHint")}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            startContent={<ShieldCheck size={14} />}
            className="font-medium shrink-0"
            onPress={() => setSetupOpen(true)}
          >
            {t("mfa.setUp")}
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
        title={t("mfa.disableTitle")}
        context={account}
        description={t("mfa.disableBody")}
        needsPassword
        allowRecoveryCode
        submitLabel={t("mfa.turnOff")}
        submitColor="danger"
        onSubmit={(password, code) => disableMutation.mutateAsync({ password, code })}
      />

      <MfaChallengeModal
        isOpen={regenOpen}
        onClose={() => setRegenOpen(false)}
        title={t("mfa.regenTitle")}
        context={account}
        description={t("mfa.regenBody")}
        submitLabel={t("mfa.generate")}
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
        <ModalHeader title={t("mfa.newCodesTitle")} context={account} />
        <ModalBody className="py-5">
          {newCodes && (
            <RecoveryCodes codes={newCodes} onDone={() => setNewCodes(null)} />
          )}
        </ModalBody>
      </Modal>
    </ModalSection>
  );
}
