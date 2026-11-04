import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format, formatDistanceToNow } from "date-fns";
import { Check, Pencil, Plus, Trash2, X } from "lucide-react";

import {
  API_TOKEN_SCOPES,
  ApiToken,
  ApiTokenCreate,
  ApiTokenCreateSchema,
  ApiTokenCreated,
  ApiTokenScope,
} from "@/api/schemas";
import {
  createApiToken,
  listApiTokens,
  renameApiToken,
  revokeApiToken,
} from "@/api/endpoints/users";
import { Chip } from "@/components/common/Chip";
import { CopyableValue } from "@/components/common/CopyableValue";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem, TextInput } from "@/components/ui/fields";
import { ModalSection } from "@/components/ui/Modal";

const KEY = ["api-tokens"];

const SCOPE_LABEL: Record<ApiTokenScope, string> = {
  read: "Read",
  "read-write": "Read-write",
};

const errText = (err: unknown, fallback: string) =>
  err instanceof Error ? err.message : fallback;

/** Settings → Account → API tokens (#319): the caller's personal `ipmz_`
 *  tokens. Only a hash is stored, so a token is shown once — in the
 *  callout right after it is created — and the list says it by its hint. */
export function ApiTokensSection() {
  const queryClient = useQueryClient();
  const tokensQuery = useQuery({ queryKey: KEY, queryFn: listApiTokens });
  const tokens = tokensQuery.data ?? [];

  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<ApiTokenCreated | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState<ApiToken | null>(null);

  const {
    control,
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
    onError: (err) => setError(errText(err, "Could not create the token.")),
  });

  const renameMutation = useMutation({
    meta: { errorToast: false }, // shown in the section (#287)
    mutationFn: (v: { id: string; name: string }) => renameApiToken(v.id, v.name),
    onSuccess: () => {
      setError(null);
      setRenaming(null);
      void invalidate();
    },
    onError: (err) => setError(errText(err, "Could not rename the token.")),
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
      setError(errText(err, "Could not revoke the token."));
    },
  });

  const submitRename = () => {
    const name = renaming?.name.trim();
    if (renaming && name) renameMutation.mutate({ id: renaming.id, name });
  };

  return (
    <ModalSection title="API tokens">
      <p className="-mt-2 text-xs leading-relaxed text-default-500">
        Send one in the{" "}
        <code className="font-mono text-default-400">Authorization: Bearer</code>{" "}
        header to call the IPMaze API from scripts and CLIs. A{" "}
        <span className="text-foreground">read</span> token can only read; a{" "}
        <span className="text-foreground">read-write</span> one can do what you can.
      </p>

      {error && <p className="text-[11px] text-danger">{error}</p>}

      {created && (
        <div className="space-y-2.5 rounded-2xl border border-success/25 bg-success/10 px-4 py-3">
          <p className="text-xs leading-relaxed">
            <span className="font-medium">{created.name}</span> is ready. Copy it
            now — you won't see it again.
          </p>
          {/* The token copies itself, glyph after it (#205). */}
          <div className="rounded-lg bg-content1 px-3 py-2">
            <CopyableValue
              value={created.token}
              kind="API token"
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
              Done
            </Button>
          </div>
        </div>
      )}

      {tokensQuery.isLoading ? (
        <p className="text-xs italic text-default-500">Loading tokens…</p>
      ) : tokensQuery.isError ? (
        <p className="text-[11px] text-danger">Could not load your API tokens.</p>
      ) : (
        tokens.length > 0 && (
          <ul className="divide-y divide-foreground/[0.06] rounded-2xl border border-foreground/[0.06]">
            {tokens.map((t) => (
              <li key={t.id} className="flex items-start gap-3 px-3.5 py-3">
                <div className="min-w-0 flex-1">
                  {renaming?.id === t.id ? (
                    <form
                      className="flex items-center gap-1.5"
                      onSubmit={(e) => {
                        e.preventDefault();
                        submitRename();
                      }}>
                      <TextInput
                        aria-label={`New name for ${t.name}`}
                        size="sm"
                        className="flex-1"
                        value={renaming.name}
                        onValueChange={(name) => setRenaming({ id: t.id, name })}
                        autoFocus
                      />
                      <Button
                        type="submit"
                        isIconOnly
                        size="sm"
                        variant="ghost"
                        aria-label="Save name"
                        isLoading={renameMutation.isPending}
                        isDisabled={!renaming.name.trim()}>
                        <Check size={14} />
                      </Button>
                      <Button
                        type="button"
                        isIconOnly
                        size="sm"
                        variant="ghost"
                        aria-label="Cancel rename"
                        onPress={() => setRenaming(null)}>
                        <X size={14} />
                      </Button>
                    </form>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate text-sm font-medium">{t.name}</p>
                      <Chip uppercase tone={t.scope === "read" ? "neutral" : "warning"}>
                        {SCOPE_LABEL[t.scope]}
                      </Chip>
                      <span className="font-mono text-[11px] text-default-500">
                        ipmz_…{t.hint}
                      </span>
                    </div>
                  )}
                  <p className="mt-1 text-[11px] text-default-500">
                    Created {format(new Date(t.created_at), "PP")} · Last used{" "}
                    {t.last_used_at
                      ? formatDistanceToNow(new Date(t.last_used_at), { addSuffix: true })
                      : "never"}
                  </p>
                </div>
                {renaming?.id !== t.id && (
                  <div className="flex shrink-0 gap-0.5">
                    <Button
                      isIconOnly
                      size="sm"
                      variant="ghost"
                      aria-label={`Rename ${t.name}`}
                      onPress={() => setRenaming({ id: t.id, name: t.name })}>
                      <Pencil size={14} />
                    </Button>
                    <Button
                      isIconOnly
                      size="sm"
                      variant="ghost"
                      className="text-danger"
                      aria-label={`Revoke ${t.name}`}
                      onPress={() => setConfirmRevoke(t)}>
                      <Trash2 size={14} />
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )
      )}

      {/* New token: the button alone says "none yet" when the list is empty. */}
      <form
        onSubmit={handleSubmit((data) => createMutation.mutate(data))}
        className="flex flex-col gap-2 sm:flex-row">
        <div className="flex-1">
          <Controller
            control={control}
            name="name"
            render={({ field }) => (
              <TextInput
                {...field}
                aria-label="Token name"
                placeholder="Name (e.g. backup-cron)"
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
              aria-label="Token scope"
              size="sm"
              className="sm:w-36"
              value={field.value}
              onChange={(k) => field.onChange(k == null ? "read" : String(k))}>
              {API_TOKEN_SCOPES.map((s) => (
                <SelectItem key={s} id={s} textValue={SCOPE_LABEL[s]}>
                  {SCOPE_LABEL[s]}
                </SelectItem>
              ))}
            </SelectInput>
          )}
        />
        <Button
          type="submit"
          variant="outline"
          size="sm"
          className="font-medium"
          startContent={<Plus size={14} />}
          isLoading={createMutation.isPending}>
          New token
        </Button>
      </form>

      <ConfirmDialog
        isOpen={!!confirmRevoke}
        onClose={() => setConfirmRevoke(null)}
        onConfirm={() => confirmRevoke && revokeMutation.mutate(confirmRevoke.id)}
        title={<>Revoke <span className="font-mono">{confirmRevoke?.name}</span>?</>}
        description="Anything using this token stops working immediately. Your other tokens are not affected. This cannot be undone."
        confirmLabel="Revoke token"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={revokeMutation.isPending}
      />
    </ModalSection>
  );
}
