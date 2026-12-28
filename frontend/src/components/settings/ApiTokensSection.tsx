import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Pencil, Plus, ShieldMinus, Trash2, X, Key } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import {
  API_TOKEN_SCOPES,
  ApiToken,
  ApiTokenCreate,
  ApiTokenCreateSchema,
  ApiTokenCreated,
  ApiTokenScope,
  TokenLimits,
} from "@/api/schemas";
import {
  createApiToken,
  limitApiToken,
  listApiTokenAddresses,
  listApiTokens,
  makeApiTokenReadOnly,
  renameApiToken,
  revokeApiToken,
} from "@/api/endpoints/users";
import { Chip } from "@/components/common/Chip";
import { CopyableValue } from "@/components/common/CopyableValue";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { LimitButton, TokenReach } from "@/components/tokens/LimitButton";
import { TokenUsage } from "@/components/tokens/TokenUsage";
import { TokenWindow } from "@/components/tokens/TokenWindow";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem, TextInput } from "@/components/ui/fields";
import { ModalSection } from "@/components/ui/Modal";

const KEY = ["api-tokens"];

/** After a scope, in the list to choose from. */
const LIMITED = ":limited";

const SCOPE_LABEL = {
  read: "apiTokens.scopes.read",
  "read-write": "apiTokens.scopes.readWrite",
} as const satisfies Record<ApiTokenScope, string>;

const LIMITED_LABEL = {
  read: "tokenLimits:list.chip",
  "read-write": "tokenLimits:list.chipWrites",
} as const satisfies Record<ApiTokenScope, string>;

const errText = (err: unknown, fallback: string) =>
  err instanceof Error ? err.message : fallback;

/** Settings → API tokens (#319): the caller's personal `ipmz_`
 *  tokens. Only a hash is stored, so a token is shown once — in the
 *  callout right after it is created — and the list says it by its hint. */
export function ApiTokensSection() {
  const { t } = useTranslation(["settings", "common", "tokenLimits"]);
  const queryClient = useQueryClient();
  const tokensQuery = useQuery({ queryKey: KEY, queryFn: listApiTokens });
  const tokens = tokensQuery.data ?? [];

  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<ApiTokenCreated | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState<ApiToken | null>(null);
  const [confirmReadOnly, setConfirmReadOnly] = useState<ApiToken | null>(null);

  // "…, limited" is a token of that scope with limits (#688): chosen in its window.
  const [limited, setLimited] = useState(false);
  const [limiting, setLimiting] = useState<{ token?: ApiToken; name?: string; scope: ApiTokenScope } | null>(null);
  const [windowError, setWindowError] = useState<string | null>(null);
  const openWindow = (target: { token?: ApiToken; name?: string; scope: ApiTokenScope }) => {
    setWindowError(null);
    setLimiting(target);
  };

  const {
    control,
    getValues,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<ApiTokenCreate>({
    resolver: zodResolver(ApiTokenCreateSchema),
    defaultValues: { name: "", scope: "read" },
  });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: KEY });

  const createMutation = useMutation({
    meta: { errorToast: false }, // shown in the section (#287)
    mutationFn: createApiToken,
    onSuccess: (tok) => {
      setError(null);
      setCreated(tok);
      reset({ name: "", scope: "read" });
      void invalidate();
    },
    onError: (err) => setError(errText(err, t("apiTokens.createFailed"))),
  });

  const limitMutation = useMutation({
    meta: { errorToast: false }, // shown in the window
    mutationFn: async ({ name, limits }: { name: string; limits: TokenLimits | null }) => {
      const token = limiting?.token;
      if (token) return void (await limitApiToken(token.id, limits));
      setCreated(await createApiToken({ name, scope: limiting?.scope ?? "read", ...(limits && { limits }) }));
      reset({ name: "", scope: "read" });
      setLimited(false);
    },
    onSuccess: () => {
      setError(null);
      setLimiting(null);
      void invalidate();
    },
    onError: (err) =>
      setWindowError(errText(err, t(limiting?.token ? "tokenLimits:saveFailed" : "tokenLimits:createFailed"))),
  });

  const renameMutation = useMutation({
    meta: { errorToast: false }, // shown in the section (#287)
    mutationFn: (v: { id: string; name: string }) => renameApiToken(v.id, v.name),
    onSuccess: () => {
      setError(null);
      setRenaming(null);
      void invalidate();
    },
    onError: (err) => setError(errText(err, t("apiTokens.renameFailed"))),
  });

  const revokeMutation = useMutation({
    meta: { errorToast: false }, // shown in the section (#287)
    mutationFn: revokeApiToken,
    onSuccess: (_, id) => {
      setError(null);
      setConfirmRevoke(null);
      if (created?.id === id) setCreated(null);
      void invalidate();
    },
    onError: (err) => {
      setConfirmRevoke(null);
      setError(errText(err, t("apiTokens.revokeFailed")));
    },
  });

  // Lowering a read-write token in place (#386): the same token keeps
  // reading and can no longer write. Never the other way — that is a new
  // token, so the action exists only on a read-write row.
  const readOnlyMutation = useMutation({
    meta: { errorToast: false }, // shown in the section (#287)
    mutationFn: makeApiTokenReadOnly,
    onSuccess: () => {
      setError(null);
      setConfirmReadOnly(null);
      void invalidate();
    },
    onError: (err) => {
      setConfirmReadOnly(null);
      setError(errText(err, t("apiTokens.readOnlyFailed")));
    },
  });

  const submitRename = () => {
    const name = renaming?.name.trim();
    if (renaming && name) renameMutation.mutate({ id: renaming.id, name });
  };


  return (
    <ModalSection icon={Key} title={t("apiTokens.title")}>
      <p className="-mt-2 text-xs leading-relaxed text-default-500">
        <Trans
          t={t}
          i18nKey="apiTokens.intro"
          components={{
            code: <code className="font-mono text-default-400" />,
            b: <span className="text-foreground" />,
          }}
        />
      </p>

      {error && <p className="text-[11px] text-danger">{error}</p>}

      {created && (
        <div className="space-y-2.5 rounded-2xl border border-success/25 bg-success/10 px-4 py-3">
          <p className="text-xs leading-relaxed">
            <Trans
              t={t}
              i18nKey="apiTokens.ready"
              values={{ name: created.name }}
              components={{ b: <span className="font-medium" /> }}
            />
          </p>
          {/* The token copies itself, glyph after it (#205). */}
          <div className="rounded-lg bg-content1 px-3 py-2">
            <CopyableValue
              value={created.token}
              kind={t("apiTokens.copyKind")}
              secret
              wrap
              className="font-mono text-xs hover:text-foreground"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="font-medium"
              onPress={() => setCreated(null)}>
              {t("common:actions.done")}
            </Button>
          </div>
        </div>
      )}

      {tokensQuery.isLoading ? (
        <p className="text-xs italic text-default-500">{t("apiTokens.loading")}</p>
      ) : tokensQuery.isError ? (
        <p className="text-[11px] text-danger">{t("apiTokens.loadFailed")}</p>
      ) : (
        tokens.length > 0 && (
          <ul className="divide-y divide-foreground/[0.06] rounded-2xl border border-foreground/[0.06]">
            {tokens.map((tok) => (
              <li key={tok.id} className="px-3.5 py-3">
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    {renaming?.id === tok.id ? (
                      <form
                        className="flex items-center gap-1.5"
                        onSubmit={(e) => {
                          e.preventDefault();
                          submitRename();
                        }}>
                        <TextInput
                          aria-label={t("apiTokens.newName", { name: tok.name })}
                          size="sm"
                          className="flex-1"
                          value={renaming.name}
                          onValueChange={(name) => setRenaming({ id: tok.id, name })}
                          autoFocus
                        />
                        <Button
                          type="submit"
                          isIconOnly
                          size="sm"
                          variant="ghost"
                          aria-label={t("apiTokens.saveName")}
                          isLoading={renameMutation.isPending}
                          isDisabled={!renaming.name.trim()}>
                          <Check size={14} />
                        </Button>
                        <Button
                          type="button"
                          isIconOnly
                          size="sm"
                          variant="ghost"
                          aria-label={t("apiTokens.cancelRename")}
                          onPress={() => setRenaming(null)}>
                          <X size={14} />
                        </Button>
                      </form>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="truncate text-sm font-medium">{tok.name}</p>
                        <Chip uppercase tone={tok.scope === "read" ? "neutral" : "warning"}>
                          {t((tok.limits ? LIMITED_LABEL : SCOPE_LABEL)[tok.scope])}
                        </Chip>
                        <span className="font-mono text-[11px] text-default-500">
                          ipmz_…{tok.hint}
                        </span>
                      </div>
                    )}
                  </div>
                  {renaming?.id !== tok.id && (
                    <div className="flex shrink-0 gap-0.5">
                      <Button
                        isIconOnly
                        size="sm"
                        variant="ghost"
                        aria-label={t("apiTokens.rename", { name: tok.name })}
                        onPress={() => setRenaming({ id: tok.id, name: tok.name })}>
                        <Pencil size={14} />
                      </Button>
                      {/* Worded, not a bare glyph: a shield says nothing on its own,
                          and a Tooltip trigger is already a role="button" — a button
                          nested in it would be two tab stops. On a phone the words
                          would squeeze the token's name: glyph only there, the
                          aria-label still says it. */}
                      {tok.scope === "read-write" && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="min-w-0 gap-1.5 px-2 font-medium"
                          aria-label={t("apiTokens.makeReadOnly", { name: tok.name })}
                          onPress={() => setConfirmReadOnly(tok)}>
                          <ShieldMinus size={14} className="shrink-0" />
                          <span className="hidden sm:inline">{t("apiTokens.readOnlyConfirm")}</span>
                        </Button>
                      )}
                      <LimitButton token={tok} onPress={() => openWindow({ token: tok, scope: tok.scope })} />
                      <Button
                        isIconOnly
                        size="sm"
                        variant="ghost"
                        className="text-danger"
                        aria-label={t("apiTokens.revoke", { name: tok.name })}
                        onPress={() => setConfirmRevoke(tok)}>
                        <Trash2 size={14} />
                      </Button>
                    </div>
                  )}
                </div>
                {tok.limits && <TokenReach limits={tok.limits} readOnly={tok.scope === "read"} />}
                <TokenUsage
                  token={tok}
                  addresses={{ queryKey: [...KEY, tok.id, "addresses"], queryFn: () => listApiTokenAddresses(tok.id) }}
                />
              </li>
            ))}
          </ul>
        )
      )}

      {/* New token: the button alone says "none yet" when the list is empty. */}
      <form
        onSubmit={(e) => {
          if (!limited) return void handleSubmit((data) => createMutation.mutate(data))(e);
          e.preventDefault();
          openWindow({ name: getValues("name"), scope: getValues("scope") });
        }}
        className="flex flex-col gap-2 sm:flex-row">
        <div className="flex-1">
          <Controller
            control={control}
            name="name"
            render={({ field }) => (
              <TextInput
                {...field}
                aria-label={t("apiTokens.nameLabel")}
                placeholder={t("apiTokens.namePlaceholder")}
                size="sm"
                isInvalid={!!errors.name}
                errorMessage={errors.name?.message}
              />
            )}
          />
        </div>
        <Controller
          control={control}
          name="scope"
          render={({ field }) => (
            <SelectInput
              aria-label={t("apiTokens.scopeLabel")}
              size="sm"
              className="sm:w-56"
              value={`${field.value}${limited ? LIMITED : ""}`}
              onChange={(k) => {
                const id = String(k ?? "read");
                setLimited(id.endsWith(LIMITED));
                field.onChange(id.replace(LIMITED, ""));
              }}>
              {API_TOKEN_SCOPES.flatMap((s) => [
                <SelectItem key={s} id={s} textValue={t(SCOPE_LABEL[s])}>
                  {t(SCOPE_LABEL[s])}
                </SelectItem>,
                <SelectItem key={`${s}${LIMITED}`} id={`${s}${LIMITED}`} textValue={t(LIMITED_LABEL[s])}>
                  {t(LIMITED_LABEL[s])}
                </SelectItem>,
              ])}
            </SelectInput>
          )}
        />
        <Button
          type="submit"
          variant="outline"
          size="sm"
          className="font-medium"
          startContent={!limited && <Plus size={14} />}
          isLoading={createMutation.isPending}>
          {limited ? t("tokenLimits:list.continue") : t("apiTokens.new")}
        </Button>
      </form>

      {/* Keyed: every opening starts from its own token, or from none. */}
      <TokenWindow
        key={limiting ? (limiting.token?.id ?? "new") : "closed"}
        isOpen={!!limiting}
        onClose={() => setLimiting(null)}
        token={limiting?.token}
        readOnly={limiting?.scope !== "read-write"}
        initialName={limiting?.name}
        isPending={limitMutation.isPending}
        error={windowError}
        onSubmit={(value) => limitMutation.mutate(value)}
      />

      <ConfirmDialog
        isOpen={!!confirmRevoke}
        onClose={() => setConfirmRevoke(null)}
        onConfirm={() => confirmRevoke && revokeMutation.mutate(confirmRevoke.id)}
        title={
          <Trans
            t={t}
            i18nKey="apiTokens.revokeTitle"
            values={{ name: confirmRevoke?.name }}
            components={{ mono: <span className="font-mono" /> }}
          />
        }
        description={t("apiTokens.revokeBody")}
        confirmLabel={t("apiTokens.revokeConfirm")}
        cancelLabel={t("common:actions.cancel")}
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={revokeMutation.isPending}
      />

      <ConfirmDialog
        isOpen={!!confirmReadOnly}
        onClose={() => setConfirmReadOnly(null)}
        onConfirm={() => confirmReadOnly && readOnlyMutation.mutate(confirmReadOnly.id)}
        title={
          <Trans
            t={t}
            i18nKey="apiTokens.readOnlyTitle"
            values={{ name: confirmReadOnly?.name }}
            components={{ mono: <span className="font-mono" /> }}
          />
        }
        description={t("apiTokens.readOnlyBody")}
        confirmLabel={t("apiTokens.readOnlyConfirm")}
        cancelLabel={t("common:actions.cancel")}
        variant="warning"
        icon={<ShieldMinus size={18} strokeWidth={2} />}
        isLoading={readOnlyMutation.isPending}
      />
    </ModalSection>
  );
}
