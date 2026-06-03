import { useState } from "react";
import {
  Button,
  Input,
  Select,
  SelectItem,
  Spinner,
  Chip,
} from "@heroui/react";
import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { Check, Copy, Eye, EyeOff, KeyRound, Plus, Trash2 } from "lucide-react";

import {
  TenantToken,
  TenantTokenCreate,
  TenantTokenCreateSchema,
  TOKEN_ROLES,
  TokenRole,
} from "@/api/schemas";
import {
  listTenantTokens,
  createTenantToken,
  deleteTenantToken,
} from "@/api/endpoints/tenants";
import { ApiError } from "@/api/client";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { copyToClipboard } from "@/lib/utils";

const TOKEN_ROLE_LABEL: Record<TokenRole, string> = {
  manager: "Manager",
  viewer: "Viewer",
};

const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1 mb-1.5";

const inputClassNames = {
  inputWrapper:
    "bg-foreground/[0.03] border-foreground/[0.08] data-[hover=true]:border-foreground/[0.15] group-data-[focus=true]:border-primary/70 group-data-[focus=true]:bg-foreground/[0.05] data-[focus-visible=true]:!ring-0 data-[focus-visible=true]:!ring-offset-0 shadow-none",
  input: "text-sm placeholder:text-default-500",
};

interface TenantTokensSectionProps {
  tenantId: string;
  /** Surface backend errors in the page-level banner. */
  onError: (err: unknown) => void;
}

/**
 * Admin-only "Service accounts / API tokens" panel for the tenant settings
 * page. Tokens are cleartext-stored server-side, so the secret stays
 * re-viewable (masked with a reveal toggle + copy). The parent gates
 * rendering on the caller's admin role.
 */
export function TenantTokensSection({
  tenantId,
  onError,
}: TenantTokensSectionProps) {
  const queryClient = useQueryClient();
  const tokensQuery = useQuery({
    queryKey: ["tenant", tenantId, "tokens"],
    queryFn: () => listTenantTokens(tenantId),
    enabled: !!tenantId,
  });
  const tokens = tokensQuery.data ?? [];

  // Per-row reveal state + the just-copied row id (for the check icon).
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  // The token minted in this session — highlighted so the secret is grabbed
  // right away (it's re-viewable anyway, but this draws the eye).
  const [newTokenId, setNewTokenId] = useState<string | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState<TenantToken | null>(null);

  const onCopy = async (token: TenantToken) => {
    const ok = await copyToClipboard(token.token);
    if (ok) {
      setCopiedId(token.id);
      setTimeout(() => setCopiedId((id) => (id === token.id ? null : id)), 1200);
    } else {
      onError(new ApiError(0, "Clipboard access denied — copy manually."));
    }
  };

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
      setNewTokenId(created.id);
      setRevealed((r) => ({ ...r, [created.id]: true }));
      queryClient.invalidateQueries({
        queryKey: ["tenant", tenantId, "tokens"],
      });
    },
    onError,
  });

  const revokeMutation = useMutation({
    mutationFn: (tokenId: string) => deleteTenantToken(tenantId, tokenId),
    onSuccess: () => {
      setConfirmRevoke(null);
      queryClient.invalidateQueries({
        queryKey: ["tenant", tenantId, "tokens"],
      });
    },
    onError: (err) => {
      setConfirmRevoke(null);
      onError(err);
    },
  });

  return (
    <section className="rounded-2xl bg-content1/40 border border-foreground/[0.06] p-5 sm:p-6 mb-6">
      <div className="flex items-center gap-2 mb-1">
        <KeyRound size={16} className="text-primary" />
        <h2 className="text-sm font-semibold tracking-tight">
          Service accounts &amp; API tokens{" "}
          <span className="text-default-400 font-mono">
            {tokens.length > 0 ? tokens.length : ""}
          </span>
        </h2>
      </div>
      <p className="text-xs leading-relaxed text-default-500 mb-5 pl-0.5">
        Long-lived tokens for automation, CLIs and agents. Each carries the
        chosen role within{" "}
        <span className="text-foreground font-medium">this tenant only</span>{" "}
        and acts as a service account — not a user.
      </p>

      {/* Create token */}
      <form
        onSubmit={handleSubmit((data) => createMutation.mutate(data))}
        className="flex flex-col sm:flex-row gap-2 mb-5"
      >
        <div className="flex-1">
          <Controller
            control={control}
            name="name"
            render={({ field }) => (
              <Input
                {...field}
                aria-label="Token name"
                placeholder="Name (e.g. speedtest-agent)"
                variant="bordered"
                radius="md"
                isInvalid={!!errors.name}
                errorMessage={errors.name?.message}
                classNames={inputClassNames}
              />
            )}
          />
        </div>
        <Controller
          control={control}
          name="role"
          render={({ field }) => (
            <Select
              aria-label="Token role"
              variant="bordered"
              radius="md"
              className="sm:w-40"
              selectedKeys={[field.value]}
              onChange={(e) => field.onChange(e.target.value)}
              disallowEmptySelection
            >
              {TOKEN_ROLES.map((r) => (
                <SelectItem key={r}>{TOKEN_ROLE_LABEL[r]}</SelectItem>
              ))}
            </Select>
          )}
        />
        <Button
          type="submit"
          color="primary"
          className="!rounded-2xl font-medium"
          startContent={<Plus size={15} />}
          isLoading={createMutation.isPending}
        >
          Create token
        </Button>
      </form>

      {tokensQuery.isLoading ? (
        <div className="flex items-center justify-center py-10">
          <Spinner color="primary" size="md" />
        </div>
      ) : tokens.length === 0 ? (
        <p className="text-xs italic text-default-500 pl-0.5">
          No tokens yet. Create one above to let automation act in this tenant.
        </p>
      ) : (
        <ul className="space-y-3">
          {tokens.map((t) => {
            const isRevealed = !!revealed[t.id];
            const isNew = t.id === newTokenId;
            return (
              <li
                key={t.id}
                className={`rounded-xl border p-3 sm:p-3.5 transition-colors ${
                  isNew
                    ? "border-primary/40 bg-primary/[0.06]"
                    : "border-foreground/[0.06] bg-foreground/[0.02]"
                }`}
              >
                <div className="flex items-start gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="text-sm font-medium truncate">{t.name}</p>
                      <Chip
                        size="sm"
                        radius="full"
                        variant="flat"
                        color={t.role === "manager" ? "primary" : "default"}
                        classNames={{ content: "text-[10px] font-medium" }}
                      >
                        {TOKEN_ROLE_LABEL[t.role]}
                      </Chip>
                      {isNew && (
                        <Chip
                          size="sm"
                          radius="full"
                          variant="flat"
                          color="success"
                          classNames={{ content: "text-[10px] font-medium" }}
                        >
                          New
                        </Chip>
                      )}
                    </div>
                    <p className="text-[11px] text-default-500 mt-0.5">
                      Created {format(new Date(t.created_at), "PP")}
                    </p>
                  </div>
                  <Button
                    isIconOnly
                    size="sm"
                    variant="light"
                    color="danger"
                    className="!rounded-full shrink-0"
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

                <div className="flex items-stretch gap-2 mt-2.5">
                  <Input
                    aria-label={`Token secret for ${t.name}`}
                    value={t.token}
                    type={isRevealed ? "text" : "password"}
                    readOnly
                    variant="bordered"
                    radius="md"
                    size="sm"
                    className="flex-1"
                    classNames={{
                      inputWrapper: inputClassNames.inputWrapper,
                      input:
                        "text-xs font-mono tracking-tight placeholder:text-default-500",
                    }}
                    endContent={
                      <button
                        type="button"
                        onClick={() =>
                          setRevealed((r) => ({ ...r, [t.id]: !r[t.id] }))
                        }
                        className="transition-colors text-default-400 hover:text-default-200"
                        aria-label={isRevealed ? "Hide token" : "Show token"}
                      >
                        {isRevealed ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    }
                  />
                  <Button
                    type="button"
                    variant="flat"
                    color={copiedId === t.id ? "success" : "default"}
                    size="sm"
                    className="!rounded-2xl shrink-0 font-medium self-stretch h-auto"
                    startContent={
                      copiedId === t.id ? (
                        <Check size={14} />
                      ) : (
                        <Copy size={14} />
                      )
                    }
                    onPress={() => onCopy(t)}
                  >
                    {copiedId === t.id ? "Copied" : "Copy"}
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
        title={`Revoke "${confirmRevoke?.name}"?`}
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
    </section>
  );
}
