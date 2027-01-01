import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Key, Plus, Trash2 } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import { ApiToken, ApiTokenCreated } from "@/api/schemas";
import {
  createApiToken,
  listApiTokenAddresses,
  listApiTokens,
  revokeApiToken,
  updateApiToken,
} from "@/api/endpoints/users";
import { CopyableValue } from "@/components/common/CopyableValue";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ServiceTokenLinks } from "@/components/tokens/ServiceTokenLinks";
import { TokenRow } from "@/components/tokens/TokenRow";
import { TokenWindow, type TokenValues } from "@/components/tokens/TokenWindow";
import { Button } from "@/components/ui/Button";
import { ModalSection } from "@/components/ui/Modal";

const KEY = ["api-tokens"];

const errText = (err: unknown, fallback: string) =>
  err instanceof Error ? err.message : fallback;

/** Settings → Personal tokens (#319): the caller's own `ipmz_` tokens. Only a
 *  hash is stored, so a token is shown once — in the callout right after it is
 *  created — and the list says it by its hint. `onLeave`: a link leaves the
 *  settings it is in. */
export function ApiTokensSection({ onLeave }: { onLeave: () => void }) {
  const { t } = useTranslation(["settings", "common", "tokenLimits"]);
  const queryClient = useQueryClient();
  const tokensQuery = useQuery({ queryKey: KEY, queryFn: listApiTokens });
  const tokens = tokensQuery.data ?? [];

  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<ApiTokenCreated | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState<ApiToken | null>(null);

  // The window makes a token, or changes one (#688).
  const [editing, setEditing] = useState<{ token?: ApiToken } | null>(null);
  const [windowError, setWindowError] = useState<string | null>(null);
  const openWindow = (token?: ApiToken) => {
    setWindowError(null);
    setEditing({ token });
  };

  const invalidate = () => queryClient.invalidateQueries({ queryKey: KEY });

  const saveMutation = useMutation({
    meta: { errorToast: false }, // shown in the window
    mutationFn: async ({ values, changed }: { values: TokenValues; changed: Partial<TokenValues> }) => {
      const token = editing?.token;
      if (token) {
        const { readOnly, ...rest } = changed;
        return void (await updateApiToken(token.id, { ...rest, ...(readOnly && { scope: "read" as const }) }));
      }
      const { readOnly, ...rest } = values;
      setCreated(await createApiToken({ ...rest, scope: readOnly ? "read" : "read-write" }));
    },
    onSuccess: () => {
      setError(null);
      setEditing(null);
      void invalidate();
    },
    onError: (err) =>
      setWindowError(errText(err, t(editing?.token ? "tokenLimits:saveFailed" : "tokenLimits:createFailed"))),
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

  return (
    <ModalSection
      icon={Key}
      title={t("apiTokens.title")}
      right={
        <Button type="button" variant="primary" size="sm" className="font-medium" startContent={<Plus size={14} />} onPress={() => openWindow()}>
          {t("tokenLimits:create")}
        </Button>
      }
    >
      <p className="text-xs leading-relaxed text-default-500">
        <Trans
          t={t}
          i18nKey="apiTokens.intro"
          components={{ b: <span className="font-medium text-foreground" /> }}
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
          <ul className="divide-y divide-foreground/[0.06] rounded-[14px] border border-foreground/[0.06]">
            {tokens.map((tok) => (
              <TokenRow
                key={tok.id}
                className="px-3.5 py-3"
                token={tok}
                hint={`ipmz_…${tok.hint}`}
                readOnly={tok.scope === "read"}
                workspaces={tok.workspaces ?? null}
                addresses={{ queryKey: [...KEY, tok.id, "addresses"], queryFn: () => listApiTokenAddresses(tok.id) }}
                deleteLabel={t("apiTokens.revoke", { name: tok.name })}
                onEdit={() => openWindow(tok)}
                onDelete={() => setConfirmRevoke(tok)}
              />
            ))}
          </ul>
        )
      )}

      <ServiceTokenLinks where="list" className="text-xs leading-relaxed text-default-500" onLeave={onLeave} />

      {/* Keyed: every opening starts from its own token, or from none. */}
      <TokenWindow
        key={editing ? (editing.token?.id ?? "new") : "closed"}
        isOpen={!!editing}
        onClose={() => setEditing(null)}
        token={editing?.token && { ...editing.token, readOnly: editing.token.scope === "read" }}
        isPending={saveMutation.isPending}
        error={windowError}
        onLeave={onLeave}
        onSubmit={(values, changed) => saveMutation.mutate({ values, changed })}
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
    </ModalSection>
  );
}
