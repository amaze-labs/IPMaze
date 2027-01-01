import { useState } from "react";
import { Spinner } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2, Key } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import { TenantToken, TenantTokenCreated } from "@/api/schemas";
import {
  listTenantTokens,
  createTenantToken,
  deleteTenantToken,
  listTenantTokenAddresses,
  updateTenantToken,
} from "@/api/endpoints/tenants";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { CopyableValue } from "@/components/common/CopyableValue";
import { TokenRow } from "@/components/tokens/TokenRow";
import { TokenWindow, type TokenValues } from "@/components/tokens/TokenWindow";
import { ModalSection } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";

interface TenantTokensSectionProps {
  tenantId: string;
  tenantName: string;
}

/**
 * Admin-only "Service tokens" panel for the tenant settings.
 * Only a hash is stored (#323), so a token is shown once — in the callout
 * right after it is created, copying itself (#205) — and the list says it
 * by its hint. The parent gates rendering on the caller's admin role.
 */
export function TenantTokensSection({ tenantId, tenantName }: TenantTokensSectionProps) {
  const { t } = useTranslation(["tenants", "common", "tokenLimits"]);
  const queryClient = useQueryClient();
  const tokensQuery = useQuery({
    queryKey: ["tenant", tenantId, "tokens"],
    queryFn: () => listTenantTokens(tenantId),
    enabled: !!tenantId,
  });
  const tokens = tokensQuery.data ?? [];

  // The token just minted: the one moment it can be copied.
  const [created, setCreated] = useState<TenantTokenCreated | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState<TenantToken | null>(null);

  // The window makes a token, or changes one (#688).
  const [editing, setEditing] = useState<{ token?: TenantToken } | null>(null);
  const [windowError, setWindowError] = useState<string | null>(null);
  const openWindow = (token?: TenantToken) => {
    setWindowError(null);
    setEditing({ token });
  };

  const saveMutation = useMutation({
    meta: { errorToast: false }, // shown in the window
    // A service token has no `workspaces`: it is this tenant's.
    mutationFn: async ({ values, changed }: { values: TokenValues; changed: Partial<TokenValues> }) => {
      const token = editing?.token;
      if (token) {
        const { readOnly, workspaces: _, ...rest } = changed;
        return void (await updateTenantToken(tenantId, token.id, { ...rest, ...(readOnly && { role: "viewer" as const }) }));
      }
      const { readOnly, workspaces: _, ...rest } = values;
      setCreated(await createTenantToken(tenantId, { ...rest, role: readOnly ? "viewer" : "manager" }));
    },
    onSuccess: () => {
      setEditing(null);
      queryClient.invalidateQueries({
        queryKey: ["tenant", tenantId, "tokens"],
      });
    },
    onError: (err) =>
      setWindowError(
        err instanceof Error
          ? err.message
          : t(editing?.token ? "tokenLimits:saveFailed" : "tokenLimits:createFailed"),
      ),
  });

  const revokeMutation = useMutation({
    mutationFn: (tokenId: string) => deleteTenantToken(tenantId, tokenId),
    onSuccess: (_, tokenId) => {
      setConfirmRevoke(null);
      if (created?.id === tokenId) setCreated(null);
      queryClient.invalidateQueries({
        queryKey: ["tenant", tenantId, "tokens"],
      });
    },
    onError: () => setConfirmRevoke(null),
  });

  return (
    <ModalSection
      icon={Key}
      title={
        <>
          {t("tokens.title")}
          {tokens.length > 0 && <span className="ml-2 text-default-400">{tokens.length}</span>}
        </>
      }
      right={
        <Button type="button" variant="primary" size="sm" className="font-medium" startContent={<Plus size={14} />} onPress={() => openWindow()}>
          {t("tokenLimits:create")}
        </Button>
      }
    >
      <p className="text-xs leading-relaxed text-default-500">
        <Trans
          t={t}
          i18nKey="tokens.intro"
          components={{ b: <span className="text-foreground font-medium" /> }}
        />
      </p>

      {created && (
        <div className="space-y-2.5 rounded-2xl border border-success/25 bg-success/10 px-4 py-3">
          <p className="text-xs leading-relaxed">
            <Trans
              t={t}
              i18nKey="tokens.ready"
              values={{ name: created.name }}
              components={{ b: <span className="font-medium" /> }}
            />
          </p>
          <div className="rounded-lg bg-content1 px-3 py-2">
            <CopyableValue
              value={created.token}
              kind={t("tokens.copyKind", { name: created.name })}
              secret
              wrap
              className="font-mono text-xs hover:text-foreground"
            />
          </div>
          <Button type="button" variant="ghost" size="sm" className="font-medium" onPress={() => setCreated(null)}>
            {t("common:actions.done")}
          </Button>
        </div>
      )}

      {tokensQuery.isLoading ? (
        <div className="flex items-center justify-center py-10">
          <Spinner color="accent" size="md" />
        </div>
      ) : tokensQuery.isError ? (
        <p role="alert" className="text-xs text-danger">
          {t("tokens.loadError")}
        </p>
      ) : tokens.length === 0 ? (
        <p className="text-xs text-default-500">
          {t("tokens.empty")}
        </p>
      ) : (
        <ul className="space-y-3">
          {tokens.map((tok) => (
            <TokenRow
              key={tok.id}
              className="rounded-[14px] border border-foreground/[0.06] bg-foreground/[0.02] p-3.5"
              token={tok}
              hint={`ipmzt_…${tok.hint}`}
              readOnly={tok.role === "viewer"}
              sites={tok.sites ?? null}
              addresses={{
                queryKey: ["tenant", tenantId, "tokens", tok.id, "addresses"],
                queryFn: () => listTenantTokenAddresses(tenantId, tok.id),
              }}
              deleteLabel={t("tokens.revoke", { name: tok.name })}
              onEdit={() => openWindow(tok)}
              onDelete={() => setConfirmRevoke(tok)}
            />
          ))}
        </ul>
      )}

      {/* Keyed: every opening starts from its own token, or from none. */}
      <TokenWindow
        key={editing ? (editing.token?.id ?? "new") : "closed"}
        isOpen={!!editing}
        onClose={() => setEditing(null)}
        token={editing?.token && { ...editing.token, readOnly: editing.token.role === "viewer" }}
        tenant={{ id: tenantId, name: tenantName }}
        isPending={saveMutation.isPending}
        error={windowError}
        onSubmit={(values, changed) => saveMutation.mutate({ values, changed })}
      />

      <ConfirmDialog
        isOpen={!!confirmRevoke}
        onClose={() => setConfirmRevoke(null)}
        onConfirm={() => confirmRevoke && revokeMutation.mutate(confirmRevoke.id)}
        title={
          <Trans
            t={t}
            i18nKey="tokens.revokeTitle"
            values={{ name: confirmRevoke?.name }}
            components={{ mono: <span className="font-mono" /> }}
          />
        }
        description={
          <Trans
            t={t}
            i18nKey="tokens.revokeDescription"
            components={{ b: <span className="text-foreground font-medium" /> }}
          />
        }
        confirmLabel={t("tokens.revokeConfirm")}
        cancelLabel={t("common:actions.cancel")}
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={revokeMutation.isPending}
      />
    </ModalSection>
  );
}
