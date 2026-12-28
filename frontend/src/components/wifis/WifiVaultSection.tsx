import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Lock, LockOpen, TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import { apiFetch, formatApiError } from "@/api/client";
import {
  disableWifiVault,
  getWifiVault,
  resetWifiVault,
  setWifiVault,
  wifiVaultKey,
  type WifiPasswordSwap,
} from "@/api/endpoints/wifiVault";
import { WifiSchema } from "@/api/schemas";
import { allOk, usePasswordPolicy } from "@/auth/passwordPolicy";
import { useWifiVault } from "@/auth/WifiVaultContext";
import { PasswordChecklist } from "@/components/auth/PasswordChecklist";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { Button } from "@/components/ui/Button";
import { TextInput, fieldLabel } from "@/components/ui/fields";
import { ModalError, ModalSection } from "@/components/ui/Modal";
import { cn } from "@/lib/utils";
import i18n from "@/i18n";
import {
  createVault,
  decryptSecret,
  encryptSecret,
  isPassphrasePwned,
  openVault,
  vaultCryptoAvailable,
} from "@/lib/wifiVault";

/** The scope's Wi-Fis that have a password, read live from that scope. */
async function scopeWifis(tenant: string | null) {
  const rows = z.array(WifiSchema).parse(await apiFetch<unknown>("/api/wifis", { tenant }));
  return rows.filter((w): w is typeof w & { password: string } => !!w.password);
}

function Field({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div>
      <label htmlFor={id} className={fieldLabel}>
        {label}
      </label>
      <TextInput id={id} type="password" autoComplete="off" aria-label={label} value={value} onValueChange={onChange} />
    </div>
  );
}

/**
 * End-to-end encryption of a scope's Wi-Fi passwords (#351), for its admin:
 * switch it on, change the passphrase, switch it off, reset after a lost
 * passphrase. Everything is encrypted / decrypted here and sent as one
 * request; the passphrase never leaves the page. `tenant` is the scope
 * (null = Personal), whatever the active one.
 */
export function WifiVaultSection({ tenant }: { tenant: string | null }) {
  const { t } = useTranslation("wifis");
  const queryClient = useQueryClient();
  const { setKeyFor } = useWifiVault();
  const vaultQuery = useQuery({ queryKey: wifiVaultKey(tenant), queryFn: () => getWifiVault({ tenant }) });
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const passphrase = usePasswordPolicy(next);
  const [busy, setBusy] = useState<null | "enable" | "change" | "disable" | "reset">(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  const vault = vaultQuery.data?.vault ?? null;
  const enabled = !!vaultQuery.data?.enabled;
  // The match check never depends on the policy fetch: a typo here is an
  // unrecoverable vault.
  const checks = [
    ...passphrase.checks,
    { label: t("vault.settings.match"), ok: !!next && next === confirm },
  ];
  const newOk = !!next && allOk(checks);

  const refresh = () => {
    setCurrent("");
    setNext("");
    setConfirm("");
    void queryClient.invalidateQueries({ queryKey: ["wifis"] });
    void queryClient.invalidateQueries({ queryKey: wifiVaultKey(tenant) });
  };

  const run = async (what: NonNullable<typeof busy>, fn: () => Promise<string>) => {
    setBusy(what);
    setError(null);
    setDone(null);
    try {
      setDone(await fn());
      refresh();
    } catch (err) {
      setError(err instanceof Error && !("status" in err) ? err.message : formatApiError(err));
    } finally {
      setBusy(null);
    }
  };

  const fail = (key: "wrongPassphrase" | "breached") => new Error(i18n.t(`wifis:vault.settings.${key}`));
  /** A row's password in clear; a row this key can't open is named (#461):
   *  a change or a disable can't go on without every password. */
  const openRow = (key: CryptoKey, w: { ssid: string; password: string }) =>
    decryptSecret(key, w.password).catch(() => {
      throw new Error(i18n.t("wifis:vault.settings.undecryptable", { ssid: w.ssid }));
    });

  /** The new passphrase's vault, after the breach check when it's on. */
  const newVault = async () => {
    if (passphrase.breachCheck && (await isPassphrasePwned(next))) throw fail("breached");
    return createVault(next);
  };
  const currentKey = async () => {
    const key = vault && (await openVault(current, vault));
    if (!key) throw fail("wrongPassphrase");
    return key;
  };

  const enable = () =>
    run("enable", async () => {
      const { vault: v, key } = await newVault();
      const rows = await scopeWifis(tenant);
      const swaps: WifiPasswordSwap[] = await Promise.all(
        rows.map(async (w) => ({ wifi_id: w.id, old: w.password, new: await encryptSecret(key, w.password) })),
      );
      await setWifiVault(v, swaps, { tenant });
      setKeyFor(tenant, { key, verifier: v.verifier });
      return t("vault.settings.enabled", { count: swaps.length });
    });

  const change = () =>
    run("change", async () => {
      const oldKey = await currentKey();
      const { vault: v, key } = await newVault();
      const rows = await scopeWifis(tenant);
      const swaps = await Promise.all(
        rows.map(async (w) => ({
          wifi_id: w.id,
          old: w.password,
          new: await encryptSecret(key, await openRow(oldKey, w)),
        })),
      );
      await setWifiVault(v, swaps, { tenant });
      setKeyFor(tenant, { key, verifier: v.verifier });
      return t("vault.settings.changed");
    });

  const disable = () =>
    run("disable", async () => {
      const key = await currentKey();
      const rows = await scopeWifis(tenant);
      const swaps = await Promise.all(
        rows.map(async (w) => ({ wifi_id: w.id, old: w.password, new: await openRow(key, w) })),
      );
      await disableWifiVault(swaps, { tenant });
      setKeyFor(tenant, undefined);
      return t("vault.settings.disabled");
    });

  const reset = () =>
    run("reset", async () => {
      await resetWifiVault({ tenant });
      setKeyFor(tenant, undefined);
      setConfirmReset(false);
      return t("vault.settings.wasReset");
    });

  if (!vaultQuery.data) return null;
  if (!vaultCryptoAvailable()) {
    return (
      <ModalSection icon={Lock} title={t("vault.settings.title")}>
        <p className="text-xs text-default-500">{t("vault.insecure")}</p>
      </ModalSection>
    );
  }

  const status = (
    <>
      {error && <ModalError>{error}</ModalError>}
      {done && <p className="text-xs text-success">{done}</p>}
    </>
  );

  if (!enabled) {
    return (
      <ModalSection icon={Lock} title={t("vault.settings.title")}>
        <div className="space-y-3">
          <p className="text-xs leading-relaxed text-default-500">{t("vault.settings.intro")}</p>
          <p className="flex gap-1.5 text-xs leading-relaxed text-warning">
            <TriangleAlert size={13} className="mt-0.5 shrink-0" aria-hidden />
            {t("vault.settings.noRecovery")}
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="vault-new" label={t("vault.settings.newPassphrase")} value={next} onChange={setNext} />
            <Field id="vault-confirm" label={t("vault.settings.confirmPassphrase")} value={confirm} onChange={setConfirm} />
          </div>
          <PasswordChecklist checks={checks} columns={2} />
          {status}
          <Button size="sm" variant="primary" className={cn(tenant === null && "ml-auto flex")} startContent={<Lock size={13} />} isDisabled={!newOk} isLoading={busy === "enable"} onPress={enable}>
            {t("vault.settings.enable")}
          </Button>
        </div>
      </ModalSection>
    );
  }

  return (
    <ModalSection icon={Lock} title={t("vault.settings.title")} right={<span className="text-xs text-success">{t("vault.settings.on")}</span>}>
      <div className="space-y-3">
        <p className="text-xs leading-relaxed text-default-500">{t("vault.settings.onIntro")}</p>
        <Field id="vault-current" label={t("vault.settings.currentPassphrase")} value={current} onChange={setCurrent} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="vault-new" label={t("vault.settings.newPassphrase")} value={next} onChange={setNext} />
          <Field id="vault-confirm" label={t("vault.settings.confirmPassphrase")} value={confirm} onChange={setConfirm} />
        </div>
        {next && <PasswordChecklist checks={checks} columns={2} />}
        {status}
        <div className={cn("flex flex-wrap gap-2", tenant === null && "justify-end")}>
          <Button size="sm" variant="primary" startContent={<KeyRound size={13} />} isDisabled={!current || !newOk || !!busy} isLoading={busy === "change"} onPress={change}>
            {t("vault.settings.change")}
          </Button>
          <Button size="sm" variant="outline" startContent={<LockOpen size={13} />} isDisabled={!current || !!busy} isLoading={busy === "disable"} onPress={disable}>
            {t("vault.settings.disable")}
          </Button>
          <Button size="sm" variant="danger-soft" isDisabled={!!busy} onPress={() => setConfirmReset(true)}>
            {t("vault.settings.reset")}
          </Button>
        </div>
      </div>
      <ConfirmDialog
        isOpen={confirmReset}
        onClose={() => setConfirmReset(false)}
        onConfirm={reset}
        title={t("vault.settings.resetTitle")}
        description={t("vault.settings.resetBody")}
        confirmLabel={t("vault.settings.reset")}
        isLoading={busy === "reset"}
      />
    </ModalSection>
  );
}
