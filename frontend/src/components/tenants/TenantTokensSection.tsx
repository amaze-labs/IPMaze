import { useState } from "react";
import { Chip, Spinner } from "@heroui/react";
import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2, Key } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import {
  TenantToken,
  TenantTokenCreate,
  TenantTokenCreated,
  TenantTokenCreateSchema,
  TokenLimits,
  TOKEN_ROLES,
  TokenRole,
} from "@/api/schemas";
import {
  listTenantTokens,
  createTenantToken,
  deleteTenantToken,
  limitTenantToken,
  listTenantTokenAddresses,
} from "@/api/endpoints/tenants";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { CopyableValue } from "@/components/common/CopyableValue";
import { LimitButton, TokenReach } from "@/components/tokens/LimitButton";
import { TokenUsage } from "@/components/tokens/TokenUsage";
import { TokenWindow } from "@/components/tokens/TokenWindow";
import { ModalSection } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem, TextInput } from "@/components/ui/fields";

/** After a role, in the list to choose from. */
const LIMITED = ":limited";

const LIMITED_LABEL = {
  viewer: "tokenLimits:list.chip",
  manager: "tokenLimits:list.chipWrites",
} as const satisfies Record<TokenRole, string>;

interface TenantTokensSectionProps {
  tenantId: string;
}

/**
 * Admin-only "Service accounts / API tokens" panel for the tenant settings.
 * Only a hash is stored (#323), so a token is shown once — in the callout
 * right after it is created, copying itself (#205) — and the list says it
 * by its hint. The parent gates rendering on the caller's admin role.
 */
export function TenantTokensSection({ tenantId }: TenantTokensSectionProps) {
  const { t } = useTranslation(["tenants", "common", "tokenLimits"]);
  const roleLabel = (r: TokenRole) => t(`roles.${r}`);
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

  // "…, limited" is a token of that role with limits (#688): chosen in its window.
  const [limited, setLimited] = useState(false);
  const [limiting, setLimiting] = useState<{ token?: TenantToken; name?: string; role: TokenRole } | null>(null);
  const [windowError, setWindowError] = useState<string | null>(null);
  const openWindow = (target: { token?: TenantToken; name?: string; role: TokenRole }) => {
    setWindowError(null);
    setLimiting(target);
  };

  const {
    control,
    getValues,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<TenantTokenCreate>({
    resolver: zodResolver(TenantTokenCreateSchema),
    defaultValues: { name: "", role: "manager" },
  });

  const createMutation = useMutation({
    mutationFn: (input: TenantTokenCreate) =>
      createTenantToken(tenantId, input),
    onSuccess: (created) => {
      reset({ name: "", role: "manager" });
      setCreated(created);
      queryClient.invalidateQueries({
        queryKey: ["tenant", tenantId, "tokens"],
      });
    },
  });

  const limitMutation = useMutation({
    meta: { errorToast: false }, // shown in the window
    mutationFn: async ({ name, limits }: { name: string; limits: TokenLimits | null }) => {
      const token = limiting?.token;
      if (token) return void (await limitTenantToken(tenantId, token.id, limits));
      setCreated(await createTenantToken(tenantId, { name, role: limiting?.role ?? "viewer", ...(limits && { limits }) }));
      reset({ name: "", role: "manager" });
      setLimited(false);
    },
    onSuccess: () => {
      setLimiting(null);
      queryClient.invalidateQueries({
        queryKey: ["tenant", tenantId, "tokens"],
      });
    },
    onError: (err) =>
      setWindowError(
        err instanceof Error
          ? err.message
          : t(limiting?.token ? "tokenLimits:saveFailed" : "tokenLimits:createFailed"),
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
      title={t("tokens.title")}
      right={tokens.length > 0 ? <span className="text-xs text-default-400">{tokens.length}</span> : undefined}
    >
      <p className="-mt-2 text-xs leading-relaxed text-default-500">
        <Trans
          t={t}
          i18nKey="tokens.intro"
          components={{ b: <span className="text-foreground font-medium" /> }}
        />
      </p>

      {/* Create token */}
      <form
        onSubmit={(e) => {
          if (!limited) return void handleSubmit((data) => createMutation.mutate(data))(e);
          e.preventDefault();
          openWindow({ name: getValues("name"), role: getValues("role") });
        }}
        className="flex flex-col sm:flex-row gap-2"
      >
        <div className="flex-1">
          <Controller
            control={control}
            name="name"
            render={({ field }) => (
              <TextInput
                {...field}
                aria-label={t("tokens.nameLabel")}
                placeholder={t("tokens.namePlaceholder")}
                isInvalid={!!errors.name}
                errorMessage={errors.name?.message}
              />
            )}
          />
        </div>
        <Controller
          control={control}
          name="role"
          render={({ field }) => (
            <SelectInput
              aria-label={t("tokens.roleLabel")}
              className="sm:w-56"
              value={`${field.value}${limited ? LIMITED : ""}`}
              onChange={(k) => {
                const id = String(k ?? "viewer");
                setLimited(id.endsWith(LIMITED));
                field.onChange(id.replace(LIMITED, ""));
              }}
            >
              {TOKEN_ROLES.flatMap((r) => [
                <SelectItem key={r} id={r} textValue={roleLabel(r)}>
                  {roleLabel(r)}
                </SelectItem>,
                <SelectItem key={`${r}${LIMITED}`} id={`${r}${LIMITED}`} textValue={t(LIMITED_LABEL[r])}>
                  {t(LIMITED_LABEL[r])}
                </SelectItem>,
              ])}
            </SelectInput>
          )}
        />
        <Button
          type="submit"
          variant="outline"
          className="font-medium"
          startContent={!limited && <Plus size={15} />}
          isLoading={createMutation.isPending}
        >
          {limited ? t("tokenLimits:list.continue") : t("tokens.create")}
        </Button>
      </form>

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
      ) : tokens.length === 0 ? (
        <p className="text-xs text-default-500">
          {t("tokens.empty")}
        </p>
      ) : (
        <ul className="space-y-3">
          {tokens.map((tok) => {
            return (
              <li
                key={tok.id}
                className="rounded-xl border border-foreground/[0.06] bg-foreground/[0.02] p-3 sm:p-3.5"
              >
                <div className="flex items-start gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="text-sm font-medium truncate">{tok.name}</p>
                      <Chip
                        size="sm"
                        variant="soft"
                        color={tok.role === "manager" ? "accent" : "default"}
                        className="rounded-full"
                      >
                        <Chip.Label className="text-[10px] font-medium">
                          {tok.limits ? t(LIMITED_LABEL[tok.role]) : roleLabel(tok.role)}
                        </Chip.Label>
                      </Chip>
                      <span className="font-mono text-[11px] text-default-500">
                        ipmzt_…{tok.hint}
                      </span>
                    </div>
                  </div>
                  <LimitButton token={tok} onPress={() => openWindow({ token: tok, role: tok.role })} />
                  <Button
                    isIconOnly
                    size="sm"
                    variant="ghost"
                    className="!rounded-full shrink-0 text-danger"
                    isLoading={
                      revokeMutation.isPending &&
                      confirmRevoke?.id === tok.id
                    }
                    onPress={() => setConfirmRevoke(tok)}
                    aria-label={t("tokens.revoke", { name: tok.name })}
                  >
                    <Trash2 size={15} />
                  </Button>
                </div>
                {tok.limits && <TokenReach limits={tok.limits} readOnly={tok.role === "viewer"} />}
                <TokenUsage
                  token={tok}
                  addresses={{
                    queryKey: ["tenant", tenantId, "tokens", tok.id, "addresses"],
                    queryFn: () => listTenantTokenAddresses(tenantId, tok.id),
                  }}
                />
              </li>
            );
          })}
        </ul>
      )}

      {/* Keyed: every opening starts from its own token, or from none. */}
      <TokenWindow
        key={limiting ? (limiting.token?.id ?? "new") : "closed"}
        isOpen={!!limiting}
        onClose={() => setLimiting(null)}
        token={limiting?.token}
        readOnly={limiting?.role !== "manager"}
        initialName={limiting?.name}
        tenant={tenantId}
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
