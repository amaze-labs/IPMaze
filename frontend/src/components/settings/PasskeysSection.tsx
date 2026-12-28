import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { format, formatDistanceToNow } from "date-fns";
import { Check, KeyRound, Pencil, Plus, Trash2, X } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import { ApiError } from "@/api/client";
import {
  addPasskey,
  getNewPasskeyOptions,
  removePasskey,
  renamePasskey,
  type IdentityProof,
  type Passkey,
} from "@/api/endpoints/passkeys";
import { useAuth } from "@/auth/AuthContext";
import { Chip } from "@/components/common/Chip";
import { IdentityProofForm, proofErrorText } from "@/components/settings/IdentityProofForm";
import { MfaChallengeModal } from "@/components/settings/MfaChallengeModal";
import { fieldLabel } from "@/components/settings/mfaStyles";
import { RecoveryCodesModal } from "@/components/settings/RecoveryCodes";
import { Button } from "@/components/ui/Button";
import { TextInput } from "@/components/ui/fields";
import { Modal, ModalBody, ModalError, ModalFooter, ModalHeader, ModalSection } from "@/components/ui/Modal";
import { dateFnsLocale } from "@/lib/dateLocale";
import { useSignInMethods } from "@/lib/useSignInMethods";
import { createPasskey, PasskeyCancelled, passkeysSupported } from "@/lib/webauthn";

/** The API's NAME_MAX. */
const NAME_MAX = 120;

/** Settings → Security → Passkeys (#663). Local mode only, as the section
 *  above it. What was added stays listed where it can't be used any more. */
export function PasskeysSection() {
  const { t } = useTranslation(["settings", "common"]);
  const { user, config, configFailed } = useAuth();
  const { mfa, passkeys: query, hasTotp, refreshAll } = useSignInMethods();
  const passkeys = query.data ?? [];
  // Two-factor too: what removing a passkey does depends on it.
  const isLoading = query.isLoading || mfa.isLoading;

  const [error, setError] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [newCodes, setNewCodes] = useState<string[] | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  // `last`: without it the account has no strong factor left, for certain.
  const [removing, setRemoving] = useState<{ passkey: Passkey; last: boolean } | null>(null);

  const renameMutation = useMutation({
    meta: { errorToast: false }, // shown in the section (#287)
    mutationFn: (v: { id: string; name: string }) => renamePasskey(v.id, v.name),
    onMutate: () => setError(null),
    onSuccess: () => {
      setRenaming(null);
      void refreshAll();
    },
    onError: (err) => setError(proofErrorText(err)),
  });
  const removeMutation = useMutation({
    meta: { errorToast: false }, // the proof form shows it (#287)
    mutationFn: (v: { id: string; proof: IdentityProof }) => removePasskey(v.id, v.proof),
    onSuccess: () => void refreshAll(),
  });

  const submitRename = () => {
    const name = renaming?.name.trim();
    if (renaming && name) renameMutation.mutate({ id: renaming.id, name });
  };

  return (
    <ModalSection icon={KeyRound} title={t("passkeys.title")}>
      <p className="-mt-2 text-xs leading-relaxed text-default-500">{t("passkeys.intro")}</p>

      <ModalError className="text-[11px]">{error}</ModalError>

      {isLoading ? (
        <p className="text-xs italic text-default-500">{t("common:states.loading")}</p>
      ) : query.isError ? (
        <p className="text-[11px] text-danger">{t("passkeys.loadFailed")}</p>
      ) : (
        passkeys.length > 0 && (
          <ul className="divide-y divide-foreground/[0.06] rounded-2xl border border-foreground/[0.06]">
            {passkeys.map((passkey) => (
              <li key={passkey.id} className="flex items-start gap-3 px-3.5 py-3">
                <div className="min-w-0 flex-1">
                  {renaming?.id === passkey.id ? (
                    <form
                      className="flex items-center gap-1.5"
                      onSubmit={(e) => {
                        e.preventDefault();
                        submitRename();
                      }}>
                      <TextInput
                        aria-label={t("passkeys.newName", { name: passkey.name })}
                        size="sm"
                        className="flex-1"
                        value={renaming.name}
                        onValueChange={(name) => setRenaming({ id: passkey.id, name })}
                        maxLength={NAME_MAX}
                        autoFocus
                      />
                      <Button
                        type="submit"
                        isIconOnly
                        size="sm"
                        variant="ghost"
                        aria-label={t("passkeys.saveName")}
                        isLoading={renameMutation.isPending}
                        isDisabled={!renaming.name.trim()}>
                        <Check size={14} />
                      </Button>
                      <Button
                        type="button"
                        isIconOnly
                        size="sm"
                        variant="ghost"
                        aria-label={t("passkeys.cancelRename")}
                        onPress={() => {
                          setRenaming(null);
                          setError(null);
                        }}>
                        <X size={14} />
                      </Button>
                    </form>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="min-w-0 truncate text-sm font-medium">{passkey.name}</p>
                      {passkey.backed_up && <Chip>{t("passkeys.synced")}</Chip>}
                      {!passkey.usable && (
                        <Chip tone="warning">
                          {t(
                            passkey.unusable_reason === "algorithm"
                              ? "passkeys.algorithmOff"
                              : "passkeys.otherAddress",
                          )}
                        </Chip>
                      )}
                    </div>
                  )}
                  <p className="mt-1 text-[11px] text-default-500">
                    {t("passkeys.usage", {
                      added: format(new Date(passkey.created_at), "PP", { locale: dateFnsLocale() }),
                      lastUsed: passkey.last_used_at
                        ? formatDistanceToNow(new Date(passkey.last_used_at), {
                            addSuffix: true,
                            locale: dateFnsLocale(),
                          })
                        : t("passkeys.never"),
                    })}
                  </p>
                </div>
                {renaming?.id !== passkey.id && (
                  <div className="flex shrink-0 gap-0.5">
                    <Button
                      isIconOnly
                      size="sm"
                      variant="ghost"
                      aria-label={t("passkeys.rename", { name: passkey.name })}
                      onPress={() => {
                        setRenaming({ id: passkey.id, name: passkey.name });
                        setError(null);
                      }}>
                      <Pencil size={14} />
                    </Button>
                    <Button
                      isIconOnly
                      size="sm"
                      variant="ghost"
                      className="text-danger"
                      aria-label={t("passkeys.remove", { name: passkey.name })}
                      onPress={() =>
                        setRemoving({ passkey, last: mfa.isSuccess && !hasTotp && passkeys.length === 1 })
                      }>
                      <Trash2 size={14} />
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )
      )}

      {!config ? (
        // Not known is not off: nothing while it loads.
        configFailed && <p className="text-[11px] text-danger">{t("passkeys.availabilityUnknown")}</p>
      ) : !config.passkeys_enabled ? (
        <p className="text-xs leading-relaxed text-default-500">
          <Trans
            t={t}
            i18nKey="passkeys.unavailable"
            components={{ code: <code className="font-mono text-default-400" /> }}
          />
        </p>
      ) : !passkeysSupported() ? (
        <p className="text-xs leading-relaxed text-default-500">{t("passkeys.unsupported")}</p>
      ) : (
        !isLoading && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="self-start font-medium"
            startContent={<Plus size={14} />}
            onPress={() => setAddOpen(true)}>
            {t("passkeys.add")}
          </Button>
        )
      )}

      <AddPasskeyModal
        isOpen={addOpen}
        onClose={() => setAddOpen(false)}
        // Kept here, not in the dialog, which closes: they are shown once.
        onAdded={(codes) => {
          if (codes.length > 0) setNewCodes(codes);
          void refreshAll();
        }}
      />

      <MfaChallengeModal
        isOpen={!!removing}
        onClose={() => setRemoving(null)}
        title={t("passkeys.removeTitle")}
        context={removing?.passkey.name}
        description={t(removing?.last ? "passkeys.removeLastBody" : "passkeys.removeBody")}
        submitLabel={t("common:actions.remove")}
        submitVariant="danger"
        onProof={async (proof) => {
          if (removing) await removeMutation.mutateAsync({ id: removing.passkey.id, proof });
        }}
      />

      <RecoveryCodesModal
        codes={newCodes}
        title={t("passkeys.codesTitle")}
        context={user ? <span className="font-mono">{user.username}</span> : undefined}
        onDone={() => setNewCodes(null)}
      />
    </ModalSection>
  );
}

/** Who's asking, then the name. The browser's prompt follows the second
 *  button: Safari opens it only right after a click. */
function AddPasskeyModal({
  isOpen,
  onClose,
  onAdded,
}: {
  isOpen: boolean;
  onClose: () => void;
  onAdded: (recoveryCodes: string[]) => void;
}) {
  const { t } = useTranslation("settings");
  const { refreshCodesLeft } = useSignInMethods();
  const [options, setOptions] = useState<unknown>(null);
  // The API's answer that sent the dialog back to its first step.
  const [refused, setRefused] = useState<string | null>(null);
  // The answer may be recovery codes, shown once: no closing before it. The
  // browser's prompt comes earlier, and closing the dialog closes that too.
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setOptions(null);
      setRefused(null);
    }
  }, [isOpen]);

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="sm"
      fit
      isDismissable={!saving}
      isKeyboardDismissDisabled={saving}
      hideCloseButton={saving}
    >
      {(close) => (
        <>
          <ModalHeader
            icon={KeyRound}
            title={t("passkeys.addTitle")}
            context={t(options === null ? "passkeys.steps.proof" : "passkeys.steps.name")}
          />
          {options === null ? (
            <IdentityProofForm
              description={t("passkeys.addBody")}
              submitLabel={t("mfa.setup.continue")}
              initialError={refused}
              onCancel={close}
              onProof={async (proof) => {
                try {
                  setOptions(await getNewPasskeyOptions(proof));
                } finally {
                  void refreshCodesLeft();
                }
              }}
            />
          ) : (
            <NewPasskeyForm
              options={options}
              isLocked={saving}
              onCancel={close}
              onSave={async (name, credential) => {
                setSaving(true);
                try {
                  return await addPasskey(name, credential);
                } finally {
                  setSaving(false);
                }
              }}
              onAdded={(codes) => {
                onAdded(codes);
                onClose();
              }}
              onRefused={(message) => {
                setRefused(message);
                setOptions(null);
              }}
            />
          )}
        </>
      )}
    </Modal>
  );
}

function NewPasskeyForm({
  options,
  isLocked,
  onCancel,
  onSave,
  onAdded,
  onRefused,
}: {
  options: unknown;
  /** The dialog can't be closed now: Cancel is off too. */
  isLocked: boolean;
  onCancel: () => void;
  /** Stores the passkey the browser made; returns the recovery codes, if any. */
  onSave: (name: string, credential: unknown) => Promise<string[]>;
  onAdded: (recoveryCodes: string[]) => void;
  /** The API said no: `options` are spent, whatever the reason. */
  onRefused: (message: string) => void;
}) {
  const { t } = useTranslation(["settings", "common"]);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [unused, setUnused] = useState(false);

  // A passkey made after the dialog is gone must not be added.
  const prompt = useRef<AbortController>(null);
  useEffect(() => () => prompt.current?.abort(), []);

  const addMutation = useMutation({
    meta: { errorToast: false }, // shown in the dialog (#287)
    mutationFn: async () => {
      prompt.current = new AbortController();
      return onSave(name.trim(), await createPasskey(options, prompt.current.signal));
    },
    onMutate: () => {
      setError(null);
      setUnused(false);
    },
    onSuccess: onAdded,
    onError: (err) => {
      if (err instanceof PasskeyCancelled) setUnused(true);
      else if (err instanceof ApiError) onRefused(proofErrorText(err));
      else setError(proofErrorText(err));
    },
  });

  return (
    <>
      <ModalBody className="py-5">
        <form
          id="new-passkey-form"
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim() && !addMutation.isPending) addMutation.mutate();
          }}
        >
          <p className="text-xs text-default-500 leading-relaxed">{t("passkeys.nameBody")}</p>
          <div>
            <label htmlFor="new-passkey-name" className={fieldLabel}>
              {t("passkeys.nameLabel")}
            </label>
            <TextInput
              id="new-passkey-name"
              aria-label={t("passkeys.nameLabel")}
              value={name}
              onValueChange={setName}
              placeholder={t("passkeys.namePlaceholder")}
              maxLength={NAME_MAX}
              autoComplete="off"
              autoFocus
            />
            {/* Always there: a status added with its text may not be read out. */}
            <div role="status">
              {unused && <p className="mt-3 text-xs text-default-500">{t("passkeys.notCreated")}</p>}
            </div>
          </div>
          <ModalError>{error}</ModalError>
        </form>
      </ModalBody>
      <ModalFooter>
        <Button variant="outline" isDisabled={isLocked} onPress={onCancel}>
          {t("common:actions.cancel")}
        </Button>
        <Button
          type="submit"
          form="new-passkey-form"
          variant="primary"
          startContent={<KeyRound size={16} />}
          isLoading={addMutation.isPending}
          isDisabled={!name.trim()}
        >
          {t("passkeys.create")}
        </Button>
      </ModalFooter>
    </>
  );
}
