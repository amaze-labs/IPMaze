import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Spinner, toast } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Trash2 } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import { ApiError } from "@/api/client";
import {
  deleteAccount,
  getAccountDeletion,
  proveAccountDeletion,
  type AccountDeletionPreview,
  type DeletionAnswer,
  type DeletionDates,
  type DeletionStep,
} from "@/api/endpoints/accountDeletion";
import { getPasskeyProofOptions } from "@/api/endpoints/passkeys";
import { allowAutoLogin, suppressAutoLogin, useAuth } from "@/auth/AuthContext";
import { useTenant } from "@/auth/TenantContext";
import { ExportButton } from "@/components/common/ExportButton";
import { OwnedWorkspaceChoice } from "@/components/settings/OwnedWorkspaceChoice";
import { proofErrorText } from "@/components/settings/IdentityProofForm";
import { codeInputClassName, fieldLabel } from "@/components/settings/mfaStyles";
import { Button } from "@/components/ui/Button";
import { TextInput } from "@/components/ui/fields";
import { ModalBody, ModalError, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { formatDate } from "@/lib/formatDate";
import { useSignInMethods } from "@/lib/useSignInMethods";
import { getPasskey, PasskeyCancelled } from "@/lib/webauthn";

interface DeleteAccountDialogProps {
  onClose: () => void;
  /** A request is on its way: the dialog must stay open. */
  onBusyChange: (isBusy: boolean) => void;
}

/**
 * Deleting your own account: what goes and what stays, then one screen per
 * confirmation the account asks for. The API keeps what was passed, so a list
 * that changed meanwhile is agreed to again without starting over.
 */
export function DeleteAccountDialog({ onClose, onBusyChange }: DeleteAccountDialogProps) {
  const { t } = useTranslation(["settings", "common"]);
  const { accountDeleted, refresh } = useAuth();
  const { refreshTenants } = useTenant();
  // Read each time the dialog opens, and never behind the person's back.
  const preview = useQuery({
    queryKey: ["account-deletion"],
    queryFn: getAccountDeletion,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const queryClient = useQueryClient();
  // Null: the list.
  const [step, setStep] = useState<DeletionStep | null>(null);
  // The workspaces they agreed to lose: what the API compares with its own.
  const [agreed, setAgreed] = useState<Agreed>({ workspaceIds: [] });
  // Offered only when the account may be used until a day (`if_until`).
  const [untilThen, setUntilThen] = useState(true);
  // Every confirmation is given, only the list is to be agreed to.
  const [isProved, setIsProved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  // The code by email: none sent for this step, one that works, or one used up.
  const [emailed, setEmailed] = useState<"none" | "good" | "spent">("none");

  const isOpen = useRef(true);
  const prompt = useRef<AbortController>(null);
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
      prompt.current?.abort();
      onBusyChange(false);
    };
  }, [onBusyChange]);

  const steps = preview.data?.steps ?? [];
  const isLast = step !== null && step === steps[steps.length - 1];

  const backToList = () => {
    setStep(null);
    void preview.refetch();
  };

  const remove = async ({ workspaceIds, activeUntil }: Agreed) => {
    // Before the request, like a sign-out: any other one answered 401 once the
    // account is gone opens the login page, which must not sign in by itself.
    suppressAutoLogin();
    let dates: DeletionDates | null;
    try {
      dates = await deleteAccount(workspaceIds, activeUntil);
    } catch (err) {
      // Refused, so the account is still there. With no answer, nobody knows.
      if (err instanceof ApiError && [403, 409, 422, 429].includes(err.status)) allowAutoLogin();
      throw err;
    }
    if (dates) {
      // Not yet: the account says from here on what is left to it.
      allowAutoLogin();
      await refresh();
      if (Date.parse(dates.suspended_from) > Date.now()) await refreshTenants();
      onClose();
      return;
    }
    await accountDeleted();
    toast.success(t("deleteAccount.deleted"));
  };

  const goTo = (next: DeletionStep) => {
    setIsProved(false);
    setStep(next);
    setEmailed("none");
    // Asked for something the list didn't say: count the steps again.
    if (!steps.includes(next)) void preview.refetch();
  };

  const run = async (action: () => Promise<void>) => {
    setError(null);
    setNotice(null);
    setIsBusy(true);
    onBusyChange(true);
    try {
      await action();
    } catch (err) {
      if (err instanceof PasskeyCancelled) {
        setNotice(t("proof.passkeyUnused"));
      } else if (err instanceof ApiError && err.code === "account_deletion_changed") {
        setIsProved(true);
        setError(proofErrorText(err));
        backToList();
      } else if (err instanceof ApiError && err.code === "account_deletion_proof_required") {
        const missing = err.params?.step as DeletionStep;
        goTo(missing);
        setError(t("deleteAccount.again"));
        if (missing === "email") await sendCode();
      } else {
        if (err instanceof ApiError && err.code === "account_deletion_email_code_spent") {
          setEmailed("spent");
        }
        setError(proofErrorText(err));
      }
    } finally {
      setIsBusy(false);
      onBusyChange(false);
    }
  };

  // Not sent, the code before it still works, if there is one.
  const notSent = (text: string) => {
    setEmailed((was) => (was === "good" ? was : "none"));
    setError(text);
  };

  const showSent = (sent: boolean | null) => {
    if (sent) setEmailed("good");
    else if (sent === false) notSent(t("deleteAccount.emailNotSent"));
  };

  const sendCode = async () => {
    try {
      const { email_sent } = await proveAccountDeletion({ send_email: true });
      // The address it went to may be newer than the one this tab knows.
      if (email_sent) await refresh();
      showSent(email_sent);
      if (email_sent) setNotice(t("deleteAccount.emailSent"));
    } catch (err) {
      notSent(proofErrorText(err));
    }
  };

  const answer = (read: () => Promise<DeletionAnswer>) =>
    run(async () => {
      const given = await read();
      if (!isOpen.current) return;
      const { next, email_sent } = await proveAccountDeletion(given);
      if (email_sent) await refresh();
      if (!isOpen.current) return;
      if (next) {
        goTo(next);
        showSent(email_sent);
      } else if (isLast) {
        await remove(agreed);
      } else {
        // Fewer steps than announced: the button said "Continue", so ask.
        setIsProved(true);
        backToList();
      }
    });

  if (step === null) {
    return (
      <>
        <ModalHeader icon={Trash2} title={t("deleteAccount.title")} />
        {preview.isSuccess && !preview.isFetching ? (
          <WhatGoes
            preview={preview.data}
            submitLabel={isProved ? t("deleteAccount.confirm") : t("mfa.setup.continue")}
            isFinal={isProved}
            isBusy={isBusy}
            error={error}
            untilThen={untilThen}
            onUntilThenChange={setUntilThen}
            onCancel={onClose}
            onBusyChange={onBusyChange}
            onHandedOver={async () => {
              // Without a spinner in place of the answers given so far.
              try {
                queryClient.setQueryData(["account-deletion"], await getAccountDeletion());
              } catch {
                void preview.refetch();
              }
              await refreshTenants();
            }}
            onAgree={(what) => {
              setAgreed(what);
              if (isProved) {
                void run(() => remove(what));
              } else {
                setError(null);
                setStep(preview.data.steps[0]);
              }
            }}
          />
        ) : (
          <>
            <ModalBody className="py-5">
              {preview.isFetching ? (
                <div className="flex justify-center py-8">
                  <Spinner aria-label={t("common:states.loading")} />
                </div>
              ) : (
                <ModalError>{proofErrorText(preview.error)}</ModalError>
              )}
            </ModalBody>
            <ModalFooter>
              <Button variant="outline" onPress={onClose}>
                {t("common:actions.cancel")}
              </Button>
              {!preview.isFetching && (
                <Button variant="primary" onPress={() => void preview.refetch()}>
                  {t("common:actions.retry")}
                </Button>
              )}
            </ModalFooter>
          </>
        )}
      </>
    );
  }

  return (
    <>
      <ModalHeader
        icon={Trash2}
        title={t("deleteAccount.title")}
        context={
          steps.includes(step)
            ? t("deleteAccount.step", { step: steps.indexOf(step) + 1, steps: steps.length })
            : undefined
        }
      />
      <StepForm
        // A field of its own for each: nothing typed is carried over.
        key={step}
        step={step}
        submitLabel={isLast ? t("deleteAccount.confirm") : t("mfa.setup.continue")}
        isLast={isLast}
        isBusy={isBusy}
        error={error}
        notice={notice}
        isEmailed={emailed !== "none"}
        onCancel={onClose}
        onAnswer={(given) => void answer(async () => given)}
        onPasskey={() =>
          void answer(async () => {
            prompt.current = new AbortController();
            const options = await getPasskeyProofOptions();
            return { passkey: await getPasskey(options, prompt.current.signal) };
          })
        }
        onSendAgain={() => void run(sendCode)}
        onOtherWay={() => {
          setError(null);
          setNotice(null);
        }}
      />
    </>
  );
}

/** What was agreed to on the first screen, sent after the confirmations. */
interface Agreed {
  workspaceIds: string[];
  activeUntil?: string;
}

function WhatGoes({
  preview,
  submitLabel,
  isFinal,
  isBusy,
  error,
  untilThen,
  onUntilThenChange,
  onCancel,
  onBusyChange,
  onHandedOver,
  onAgree,
}: {
  preview: AccountDeletionPreview;
  submitLabel: string;
  /** Agreeing deletes the account, with no step after it. */
  isFinal: boolean;
  isBusy: boolean;
  error: string | null;
  untilThen: boolean;
  onUntilThenChange: (untilThen: boolean) => void;
  onCancel: () => void;
  onBusyChange: (isBusy: boolean) => void;
  /** A workspace has a new owner: the list to agree to is another one. */
  onHandedOver: () => Promise<void>;
  onAgree: (agreed: Agreed) => void;
}) {
  const { t } = useTranslation(["settings", "common"]);
  const { user, config } = useAuth();
  const [understood, setUnderstood] = useState(false);
  const deleted = preview.workspaces.filter((w) => w.outcome === "deleted");
  const kept = preview.workspaces.filter((w) => w.outcome === "kept");
  const until = untilThen ? preview.if_until : null;
  // Null: with no wait, the account is gone at once.
  const dates = until ?? preview.if_now;
  // One answer for each (#738), and the new owners named from here.
  const [toDelete, setToDelete] = useState<string[]>([]);
  const [handedTo, setHandedTo] = useState<Record<string, string>>({});
  const [isHandingOver, setIsHandingOver] = useState(false);
  const isAnswered = deleted.every((w) => toDelete.includes(w.id));

  return (
    <>
      <ModalBody className="gap-5 py-5">
        {user?.personal_workspace && (
          <section>
            <h3 className={fieldLabel}>{t("deleteAccount.goes")}</h3>
            <PersonalRow day={dates?.delete_after ?? null} />
          </section>
        )}

        {deleted.length > 0 && (
          <section>
            <h3 className={fieldLabel}>{t("deleteAccount.choose")}</h3>
            <ul className="divide-y divide-foreground/[0.06] rounded-medium border border-foreground/[0.08]">
              {deleted.map((w) => (
                <OwnedWorkspaceChoice
                  key={w.id}
                  workspace={w}
                  dates={dates}
                  isDeleted={toDelete.includes(w.id)}
                  onDeletedChange={(isDeleted) =>
                    setToDelete((ids) => [...ids.filter((x) => x !== w.id), ...(isDeleted ? [w.id] : [])])
                  }
                  isDisabled={isBusy || isHandingOver}
                  onBusyChange={(busy) => {
                    setIsHandingOver(busy);
                    onBusyChange(busy);
                  }}
                  onHandedOver={async (newOwner) => {
                    setHandedTo((was) => ({ ...was, [w.id]: newOwner }));
                    await onHandedOver();
                  }}
                />
              ))}
            </ul>
          </section>
        )}

        {/* Always there: a status added with its text may not be read out. */}
        <div role="status" className="sr-only">
          {kept
            .filter((w) => handedTo[w.id])
            .map((w) => `${w.name}: ${t("deleteAccount.handedOver", { name: handedTo[w.id] })}`)
            .join(" ")}
        </div>
        {kept.length > 0 && (
          <section>
            <h3 className={fieldLabel}>{t("deleteAccount.stays")}</h3>
            <ul className="divide-y divide-foreground/[0.06] rounded-medium border border-foreground/[0.08]">
              {kept.map((w) => (
                <li key={w.id} className="break-words px-3 py-2.5 text-sm">
                  {w.name}
                  {handedTo[w.id] && (
                    <p className="text-xs text-default-500">
                      {t("deleteAccount.handedOver", { name: handedTo[w.id] })}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}

        {preview.if_until && (
          <fieldset className="space-y-2 text-sm">
            <legend className={fieldLabel}>{t("deleteAccount.when")}</legend>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="radio"
                name="delete-account-when"
                className="accent-primary"
                checked={untilThen}
                onChange={() => onUntilThenChange(true)}
              />
              {t("deleteAccount.useUntil", { date: formatDate(preview.if_until.suspended_from) })}
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="radio"
                name="delete-account-when"
                className="accent-primary"
                checked={!untilThen}
                onChange={() => onUntilThenChange(false)}
              />
              {t(preview.if_now ? "deleteAccount.suspendNow" : "deleteAccount.deleteNow")}
            </label>
          </fieldset>
        )}

        <div className="space-y-1 text-sm leading-relaxed">
          <p className="font-medium">
            {dates
              ? t("deleteAccount.cancelUntil", { date: formatDate(dates.delete_after) })
              : t("deleteAccount.noUndo")}
          </p>
          {config?.mode === "local" && !config.registration_enabled && (
            <p>{t("deleteAccount.registrationClosed")}</p>
          )}
          {config?.mode === "oidc" && <p>{t("deleteAccount.providerAccount")}</p>}
        </div>

        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="accent-primary"
            checked={understood}
            onChange={(e) => setUnderstood(e.target.checked)}
          />
          {t("deleteAccount.understood")}
        </label>
        <ModalError>{error}</ModalError>
      </ModalBody>
      <ModalFooter>
        <Button variant="outline" isDisabled={isBusy || isHandingOver} onPress={onCancel}>
          {t("common:actions.cancel")}
        </Button>
        <Button
          variant={isFinal ? "danger" : "primary"}
          isDisabled={!understood || !isAnswered || isHandingOver}
          isLoading={isBusy}
          onPress={() =>
            onAgree({
              workspaceIds: deleted.map((w) => w.id),
              activeUntil: until?.suspended_from,
            })
          }
        >
          {submitLabel}
        </Button>
      </ModalFooter>
    </>
  );
}

/** `day` null: at once. */
function PersonalRow({ day }: { day: string | null }) {
  const { t } = useTranslation(["settings", "common"]);
  const name = t("common:entities.personal");
  return (
    <div className="flex items-center justify-between gap-3 rounded-medium border border-foreground/[0.08] px-3 py-2">
      <div className="min-w-0">
        <p className="break-words text-sm font-medium">{name}</p>
        <p className="text-xs text-default-500">{t("deleteAccount.personalHint")}</p>
        {day && (
          <p className="text-xs text-default-500">
            {t("deleteAccount.deletedOn", { date: formatDate(day) })}
          </p>
        )}
      </div>
      <ExportButton tenant={null} name={name} />
    </div>
  );
}

interface StepFormProps {
  step: DeletionStep;
  submitLabel: string;
  isLast: boolean;
  isBusy: boolean;
  error: string | null;
  notice: string | null;
  /** A code went to their address. */
  isEmailed: boolean;
  onCancel: () => void;
  onAnswer: (answer: DeletionAnswer) => void;
  onPasskey: () => void;
  onSendAgain: () => void;
  /** The passkey for a recovery code, or back. */
  onOtherWay: () => void;
}

/** One confirmation, one field. */
function StepForm(props: StepFormProps) {
  return props.step === "passkey" ? <PasskeyStep {...props} /> : <FieldStep {...props} />;
}

/** The passkey, or a recovery code for whoever doesn't have it here. */
function PasskeyStep(props: StepFormProps) {
  const { t } = useTranslation("settings");
  const { isKnown, canUsePasskey, hasUsablePasskey, codesLeft } = useSignInMethods();
  const [withCode, setWithCode] = useState(false);

  if (isKnown && !canUsePasskey && codesLeft === 0) {
    return (
      <StepFrame {...props} submitLabel={null}>
        <p className="text-sm leading-relaxed">
          {t(hasUsablePasskey ? "proof.otherBrowser" : "proof.noWay")}
        </p>
      </StepFrame>
    );
  }

  const asksCode = withCode || (isKnown && !canUsePasskey);
  const otherWay = (!isKnown || canUsePasskey) && (
    <button
      type="button"
      disabled={props.isBusy}
      onClick={() => {
        setWithCode((v) => !v);
        props.onOtherWay();
      }}
      className="text-xs text-link hover:underline disabled:opacity-50"
    >
      {t(asksCode ? "proof.passkeyInstead" : "deleteAccount.recoveryInstead")}
    </button>
  );

  if (asksCode) return <FieldStep {...props} extra={otherWay} />;
  return (
    <StepFrame {...props} icon={<KeyRound size={16} />} onSubmit={props.onPasskey}>
      <p className="text-sm leading-relaxed">{t("deleteAccount.passkeyHint")}</p>
      {otherWay}
    </StepFrame>
  );
}

function FieldStep({ extra, ...props }: StepFormProps & { extra?: ReactNode }) {
  const { t } = useTranslation("settings");
  const { user } = useAuth();
  const id = useId();
  const [value, setValue] = useState("");
  const { step } = props;

  const label = {
    password: t("mfa.challenge.password"),
    username: t("profile.username"),
    code: t("mfa.challenge.codeOrRecovery"),
    // Only ever a recovery code here.
    passkey: t("mfa.challenge.recoveryCode"),
    email: t("deleteAccount.emailCode"),
  }[step];
  const isCode = step === "code" || step === "passkey" || step === "email";
  // The API takes six digits, and a mail client may copy a space with them.
  const typed = step === "email" ? value.replace(/\s/g, "") : isCode ? value.trim() : value;
  const canSubmit = step === "email" ? /^\d{6}$/.test(typed) : typed.length > 0;

  const submit = () => {
    if (step === "password") props.onAnswer({ password: typed });
    else if (step === "username") props.onAnswer({ username: typed });
    else if (step === "email") props.onAnswer({ email_code: typed });
    else props.onAnswer({ code: typed });
  };

  return (
    <StepFrame {...props} canSubmit={canSubmit} onSubmit={submit}>
      {step === "username" && (
        <p className="text-sm leading-relaxed">
          <Trans
            t={t}
            i18nKey="deleteAccount.usernameHint"
            values={{ username: user?.username }}
            components={{ name: <span className="break-all font-mono" /> }}
          />
        </p>
      )}
      {step === "email" && props.isEmailed && (
        <p className="text-sm leading-relaxed">
          <Trans
            t={t}
            i18nKey="deleteAccount.emailHint"
            values={{ email: user?.email }}
            components={{ address: <span className="break-all font-medium" /> }}
          />
        </p>
      )}
      <div>
        <label htmlFor={`${id}-field`} className={fieldLabel}>
          {label}
        </label>
        <TextInput
          id={`${id}-field`}
          aria-label={label}
          type={step === "password" ? "password" : "text"}
          value={value}
          onValueChange={setValue}
          autoComplete={
            step === "password"
              ? "current-password"
              : step === "code" || step === "email"
                ? "one-time-code"
                : "off"
          }
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck="false"
          autoFocus
          inputMode={step === "email" ? "numeric" : "text"}
          placeholder={
            step === "code"
              ? t("mfa.challenge.placeholderOrRecovery")
              : step === "passkey"
                ? "xxxxx-xxxxx-xxxxx"
                : step === "email"
                  ? "123456"
                  : undefined
          }
          inputClassName={isCode ? codeInputClassName : undefined}
        />
      </div>
      {extra}
      {step === "email" && (
        <button
          type="button"
          disabled={props.isBusy}
          onClick={() => {
            // The code typed so far is the old one's.
            setValue("");
            props.onSendAgain();
          }}
          className="text-xs text-link hover:underline disabled:opacity-50"
        >
          {t("profile.emailSendAgain")}
        </button>
      )}
    </StepFrame>
  );
}

function StepFrame({
  submitLabel,
  isLast,
  isBusy,
  error,
  notice,
  icon,
  canSubmit = true,
  onCancel,
  onSubmit,
  children,
}: Pick<StepFormProps, "isLast" | "isBusy" | "error" | "notice" | "onCancel"> & {
  /** Null: there is nothing to answer here. */
  submitLabel: string | null;
  icon?: ReactNode;
  canSubmit?: boolean;
  onSubmit?: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation("common");
  const id = useId();
  return (
    <>
      <ModalBody className="py-5">
        <form
          id={id}
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (canSubmit && !isBusy) onSubmit?.();
          }}
        >
          {children}
          {/* Always there: a status added with its text may not be read out. */}
          <div role="status">
            {notice && <p className="text-xs text-default-500">{notice}</p>}
          </div>
          <ModalError>{error}</ModalError>
        </form>
      </ModalBody>
      <ModalFooter>
        <Button variant="outline" isDisabled={isBusy} onPress={onCancel}>
          {t(submitLabel === null ? "actions.close" : "actions.cancel")}
        </Button>
        {submitLabel !== null && (
          <Button
            type="submit"
            form={id}
            variant={isLast ? "danger" : "primary"}
            startContent={icon}
            isLoading={isBusy}
            isDisabled={!canSubmit}
          >
            {submitLabel}
          </Button>
        )}
      </ModalFooter>
    </>
  );
}
