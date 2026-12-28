import { useState } from "react";
import { Lock, LockOpen } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useWifiVault } from "@/auth/WifiVaultContext";
import { Button } from "@/components/ui/Button";
import { TextInput, fieldLabel } from "@/components/ui/fields";
import { Modal, ModalBody, ModalError, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { Tooltip } from "@/components/ui/Tooltip";
import { vaultCryptoAvailable } from "@/lib/wifiVault";

/**
 * "Unlock credentials" / "Lock" at the top of the Wi-Fi pages (#351), only
 * where the scope encrypts its Wi-Fi passwords. Unlocking asks the
 * passphrase, derives the key in this tab and keeps it in memory until the
 * tab is closed or "Lock" is pressed; the passphrase never leaves the page.
 */
export function WifiVaultBar() {
  const { t } = useTranslation(["wifis", "common"]);
  const { state, key, unlock, lock } = useWifiVault();
  const [open, setOpen] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [wrong, setWrong] = useState(false);
  const [busy, setBusy] = useState(false);

  if (!state?.enabled) return null;
  if (key) {
    return (
      <Button variant="outline" size="sm" startContent={<Lock size={13} />} onPress={lock}>
        {t("vault.lock")}
      </Button>
    );
  }
  if (!vaultCryptoAvailable()) {
    return (
      <Tooltip content={t("vault.insecure")} delay={200} contentClassName="max-w-xs text-xs">
        <Button variant="outline" size="sm" isDisabled startContent={<LockOpen size={13} />}>
          {t("vault.unlock")}
        </Button>
      </Tooltip>
    );
  }

  const close = () => {
    setOpen(false);
    setPassphrase("");
    setWrong(false);
  };
  const submit = async () => {
    if (!passphrase) return;
    setBusy(true);
    try {
      const ok = await unlock(passphrase);
      if (ok) close();
      else setWrong(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button variant="primary" size="sm" startContent={<LockOpen size={13} />} onPress={() => setOpen(true)}>
        {t("vault.unlock")}
      </Button>
      <Modal isOpen={open} onOpenChange={(o) => !o && close()} size="sm" fit>
        {(dismiss) => (
          <>
            <ModalHeader icon={Lock} title={t("vault.unlockTitle")} context={t("vault.unlockContext")} />
            <ModalBody className="py-4">
              <form
                id="wifi-vault-unlock"
                onSubmit={(e) => {
                  e.preventDefault();
                  void submit();
                }}
                className="space-y-2"
              >
                <label htmlFor="wifi-vault-passphrase" className={fieldLabel}>
                  {t("vault.passphrase")}
                </label>
                <TextInput
                  id="wifi-vault-passphrase"
                  type="password"
                  autoFocus
                  autoComplete="off"
                  aria-label={t("vault.passphrase")}
                  value={passphrase}
                  onValueChange={(v) => {
                    setPassphrase(v);
                    setWrong(false);
                  }}
                  isInvalid={wrong}
                />
                {wrong && <ModalError>{t("vault.wrongPassphrase")}</ModalError>}
                <p className="text-xs text-default-400">{t("vault.unlockHint")}</p>
              </form>
            </ModalBody>
            <ModalFooter>
              <Button variant="outline" onPress={dismiss}>
                {t("common:actions.cancel")}
              </Button>
              <Button type="submit" form="wifi-vault-unlock" variant="primary" isLoading={busy} isDisabled={!passphrase}>
                {t("vault.unlockAction")}
              </Button>
            </ModalFooter>
          </>
        )}
      </Modal>
    </>
  );
}
