import { useState } from "react";
import { Chip, Spinner } from "@heroui/react";
import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format, formatDistanceToNow } from "date-fns";
import { Plus, Trash2 } from "lucide-react";

import {
  TenantToken,
  TenantTokenCreate,
  TenantTokenCreated,
  TenantTokenCreateSchema,
  TOKEN_ROLES,
  TokenRole,
} from "@/api/schemas";
import {
  listTenantTokens,
  createTenantToken,
  deleteTenantToken,
} from "@/api/endpoints/tenants";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { CopyableValue } from "@/components/common/CopyableValue";
import { ModalSection } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem, TextInput, fieldLabel } from "@/components/ui/fields";

const TOKEN_ROLE_LABEL: Record<TokenRole, string> = {
  manager: "Manager",
  viewer: "Viewer",
};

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


  const {
    control,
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
      title="Service accounts & API tokens"
      right={tokens.length > 0 ? <span className="text-xs text-default-400">{tokens.length}</span> : undefined}
    >
      <p className="-mt-2 text-xs leading-relaxed text-default-500">
        Long-lived tokens for automation, CLIs and agents. Each carries the
        chosen role within{" "}
        <span className="text-foreground font-medium">this tenant only</span>{" "}
        and acts as a service account — not a user.
      </p>

      {/* Create token */}
      <form
        onSubmit={handleSubmit((data) => createMutation.mutate(data))}
        className="flex flex-col sm:flex-row gap-2"
      >
        <div className="flex-1">
          <Controller
            control={control}
            name="name"
            render={({ field }) => (
              <TextInput
                {...field}
                aria-label="Token name"
                placeholder="Name (e.g. backup-script)"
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
              aria-label="Token role"
              className="sm:w-40"
              value={field.value}
              onChange={(k) => field.onChange(k == null ? "" : String(k))}
            >
              {TOKEN_ROLES.map((r) => (
                <SelectItem key={r} id={r} textValue={TOKEN_ROLE_LABEL[r]}>
                  {TOKEN_ROLE_LABEL[r]}
                </SelectItem>
              ))}
            </SelectInput>
          )}
        />
        <Button
          type="submit"
          variant="outline"
          className="font-medium"
          startContent={<Plus size={15} />}
          isLoading={createMutation.isPending}
        >
          Create token
        </Button>
      </form>

      {created && (
        <div className="space-y-2.5 rounded-2xl border border-success/25 bg-success/10 px-4 py-3">
          <p className="text-xs leading-relaxed">
            <span className="font-medium">{created.name}</span> is ready. Copy it
            now — you won't see it again.
          </p>
          <div className="rounded-lg bg-content1 px-3 py-2">
            <CopyableValue
              value={created.token}
              kind={`token for ${created.name}`}
              secret
              wrap
              className="font-mono text-xs hover:text-foreground"
            />
          </div>
          <Button type="button" variant="ghost" size="sm" className="font-medium" onPress={() => setCreated(null)}>
            Done
          </Button>
        </div>
      )}

      {tokensQuery.isLoading ? (
        <div className="flex items-center justify-center py-10">
          <Spinner color="accent" size="md" />
        </div>
      ) : tokens.length === 0 ? (
        <p className="text-xs text-default-500">
          No tokens yet. Create one above to let automation act in this tenant.
        </p>
      ) : (
        <ul className="space-y-3">
          {tokens.map((t) => {
            return (
              <li
                key={t.id}
                className="rounded-xl border border-foreground/[0.06] bg-foreground/[0.02] p-3 sm:p-3.5"
              >
                <div className="flex items-start gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="text-sm font-medium truncate">{t.name}</p>
                      <Chip
                        size="sm"
                        variant="soft"
                        color={t.role === "manager" ? "accent" : "default"}
                        className="rounded-full"
                      >
                        <Chip.Label className="text-[10px] font-medium">
                          {TOKEN_ROLE_LABEL[t.role]}
                        </Chip.Label>
                      </Chip>
                      <span className="font-mono text-[11px] text-default-500">
                        ipmzt_…{t.hint}
                      </span>
                    </div>
                    <p className="text-[11px] text-default-500 mt-0.5">
                      Created {format(new Date(t.created_at), "PP")} · Last used{" "}
                      {t.last_used_at
                        ? formatDistanceToNow(new Date(t.last_used_at), { addSuffix: true })
                        : "never"}
                    </p>
                  </div>
                  <Button
                    isIconOnly
                    size="sm"
                    variant="ghost"
                    className="!rounded-full shrink-0 text-danger"
                    isLoading={
                      revokeMutation.isPending &&
                      confirmRevoke?.id === t.id
                    }
                    onPress={() => setConfirmRevoke(t)}
                    aria-label={`Revoke ${t.name}`}
                  >
                    <Trash2 size={15} />
                  </Button>
                </div>

              </li>
            );
          })}
        </ul>
      )}

      <ConfirmDialog
        isOpen={!!confirmRevoke}
        onClose={() => setConfirmRevoke(null)}
        onConfirm={() => confirmRevoke && revokeMutation.mutate(confirmRevoke.id)}
        title={<>Revoke <span className="font-mono">{confirmRevoke?.name}</span>?</>}
        description={
          <>
            Any automation using this token will immediately stop working.
            Resources it already created are{" "}
            <span className="text-foreground font-medium">not</span> deleted.
            This cannot be undone.
          </>
        }
        confirmLabel="Revoke token"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={revokeMutation.isPending}
      />
    </ModalSection>
  );
}
