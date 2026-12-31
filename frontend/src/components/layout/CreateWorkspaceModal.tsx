import { Building2, Check, Home, type LucideIcon, Minus, Plus } from "lucide-react";
import { type FormEvent, useState } from "react";
import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { TenantCreate, TenantCreateSchema } from "@/api/schemas";
import { createTenant } from "@/api/endpoints/tenants";
import { openPersonalWorkspace } from "@/api/endpoints/workspace";
import { useTenant } from "@/auth/TenantContext";
import { Chip } from "@/components/common/Chip";
import { Button } from "@/components/ui/Button";
import { TextAreaInput, TextInput, fieldLabel, fieldLabelSuffix } from "@/components/ui/fields";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { cn } from "@/lib/utils";

type Kind = "personal" | "tenant";

interface CreateWorkspaceModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function CreateWorkspaceModal({ isOpen, onClose }: CreateWorkspaceModalProps) {
  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="lg"
      className="sm:max-w-[740px]"
    >
      {/* Mounted with the dialog: every opening starts from nothing. */}
      {(close) => <CreateWorkspaceForm close={close} onClose={onClose} />}
    </Modal>
  );
}

/** The one place a workspace is created from the menu (#740): which kind,
 *  and for a tenant its name. */
function CreateWorkspaceForm({ close, onClose }: { close: () => void; onClose: () => void }) {
  const { t } = useTranslation(["layout", "auth", "common"]);
  const { enterWorkspace, hasPersonal } = useTenant();
  const [picked, setPicked] = useState<Kind | null>(null);

  const {
    control,
    handleSubmit,
    formState: { errors },
  } = useForm<TenantCreate>({
    resolver: zodResolver(TenantCreateSchema),
    defaultValues: { name: "", description: "" },
  });

  const tenant = useMutation({
    mutationFn: async (input: TenantCreate) => createTenant(input),
    onSuccess: async (created) => {
      await enterWorkspace(created.id);
      onClose();
    },
  });
  const personal = useMutation({
    mutationFn: openPersonalWorkspace,
    onSuccess: async () => {
      await enterWorkspace(null);
      onClose();
    },
  });
  const pending = tenant.isPending || personal.isPending;

  // While ours is being made and entered, the card must not say it was
  // there already.
  const taken = hasPersonal && !personal.isPending;
  const kind: Kind | null = taken ? "tenant" : picked;

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    if (kind === "personal") personal.mutate();
    if (kind === "tenant") void handleSubmit((data) => tenant.mutate(data))(e);
  };

  const card = (value: Kind, icon: LucideIcon, line: string, good: string[], bad: string[]) => (
    <KindCard
      value={value}
      icon={icon}
      title={t(`auth:choice.${value}.title`)}
      line={line}
      good={good}
      bad={bad}
      selected={kind === value}
      taken={value === "personal" && taken}
      onSelect={setPicked}
    />
  );

  return (
    <>
      <ModalHeader icon={Plus} title={t("createWorkspace.title")} context={t("createWorkspace.context")} />

      <ModalBody className="py-5">
        <form id="create-workspace-form" onSubmit={onSubmit} noValidate className="space-y-5">
          <fieldset disabled={pending} className="grid gap-4 sm:grid-cols-2">
            <legend className="sr-only">{t("createWorkspace.context")}</legend>
            {card(
              "personal",
              Home,
              t("auth:choice.personal.home"),
              [t("createWorkspace.personal.private"), t("createWorkspace.personal.simple"), t("createWorkspace.personal.keys")],
              [t("auth:choice.personal.notShared"), t("auth:choice.personal.noAudit")],
            )}
            {card(
              "tenant",
              Building2,
              t("createWorkspace.tenant.line"),
              [
                t("createWorkspace.tenant.team"),
                t("createWorkspace.tenant.audit"),
                t("createWorkspace.tenant.mfa"),
                t("createWorkspace.tenant.keys"),
                t("createWorkspace.tenant.customers"),
                t("createWorkspace.tenant.owners"),
              ],
              [t("createWorkspace.tenant.members")],
            )}
          </fieldset>

          {kind === "tenant" && (
            <>
              <div>
                <label htmlFor="tenant-name" className={fieldLabel}>
                  {t("common:fields.name")}
                </label>
                <Controller
                  control={control}
                  name="name"
                  render={({ field }) => (
                    <TextInput
                      {...field}
                      id="tenant-name"
                      aria-label={t("common:fields.name")}
                      isRequired
                      // Only when preselected: chosen with the arrows, the
                      // focus stays on the cards.
                      autoFocus={hasPersonal}
                      isInvalid={!!errors.name}
                      errorMessage={errors.name?.message}
                    />
                  )}
                />
              </div>

              <div>
                <label htmlFor="tenant-description" className={fieldLabel}>
                  {t("common:fields.description")}{" "}
                  <span className={fieldLabelSuffix}>{t("form.optional")}</span>
                </label>
                <Controller
                  control={control}
                  name="description"
                  render={({ field }) => (
                    <TextAreaInput
                      {...field}
                      id="tenant-description"
                      aria-label={t("common:fields.description")}
                      value={field.value ?? ""}
                      minRows={2}
                      isInvalid={!!errors.description}
                      errorMessage={errors.description?.message}
                    />
                  )}
                />
              </div>
            </>
          )}
        </form>
      </ModalBody>

      <ModalFooter>
        <Button variant="outline" onPress={close}>
          {t("common:actions.cancel")}
        </Button>
        <Button
          type="submit"
          form="create-workspace-form"
          variant="primary"
          isDisabled={!kind}
          isLoading={pending}
        >
          {kind ? t(`createWorkspace.${kind}.submit`) : t("auth:choice.continue")}
        </Button>
      </ModalFooter>
    </>
  );
}

/** A radio drawn as a card: what the kind is for, what it gives and what it
 *  lacks. The whole card is its label. */
function KindCard({
  value,
  icon: Icon,
  title,
  line,
  good,
  bad,
  selected,
  taken,
  onSelect,
}: {
  value: Kind;
  icon: LucideIcon;
  title: string;
  line: string;
  good: string[];
  bad: string[];
  selected: boolean;
  /** The account has this one already: it can't be picked. */
  taken: boolean;
  onSelect: (kind: Kind) => void;
}) {
  const { t } = useTranslation("layout");
  const id = `new-workspace-${value}`;
  return (
    <label
      htmlFor={id}
      className={cn(
        "relative flex flex-col rounded-2xl border p-4 transition-shadow sm:px-3.5",
        "has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-primary",
        taken
          ? "border-dashed border-foreground/20"
          : selected
            ? "cursor-pointer border-primary bg-primary/[0.06] ring-1 ring-primary"
            : "cursor-pointer border-foreground/10 hover:border-foreground/25",
      )}
    >
      <input
        type="radio"
        id={id}
        name="new-workspace-kind"
        value={value}
        checked={selected}
        disabled={taken}
        onChange={() => onSelect(value)}
        aria-labelledby={`${id}-title`}
        aria-describedby={cn(taken && `${id}-taken`, `${id}-line`, `${id}-list`)}
        className="sr-only"
      />
      <span className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1">
        <Icon size={18} aria-hidden className={selected ? "text-link" : "text-default-500"} />
        <span id={`${id}-title`} className="min-w-0 flex-1 text-[15px] font-semibold text-foreground">
          {title}
        </span>
        {taken ? (
          <span id={`${id}-taken`}>
            <Chip>{t("createWorkspace.personal.taken")}</Chip>
          </span>
        ) : (
          <span
            aria-hidden
            className={cn(
              "grid h-5 w-5 shrink-0 place-items-center rounded-full border-2",
              selected ? "border-primary bg-primary" : "border-default-400",
            )}
          >
            {selected && <span className="h-2 w-2 rounded-full bg-primary-foreground" />}
          </span>
        )}
      </span>
      <span id={`${id}-line`} className="mt-2 block text-sm text-default-500">
        {line}
      </span>
      <span id={`${id}-list`} role="list" className="mt-3 flex flex-col gap-2 text-pretty border-t border-foreground/[0.08] pt-3">
        {good.map((text) => (
          <span key={text} role="listitem" className="flex gap-2.5 text-[13px] text-foreground">
            <Check size={15} aria-hidden className="mt-0.5 shrink-0 text-success-fg" />
            <span>
              <span className="sr-only">{t("createWorkspace.advantage")} </span>
              {text}
            </span>
          </span>
        ))}
        {bad.map((text) => (
          <span key={text} role="listitem" className="flex gap-2.5 text-[13px] text-default-500">
            <Minus size={15} aria-hidden className="mt-0.5 shrink-0" />
            <span>
              <span className="sr-only">{t("createWorkspace.limit")} </span>
              {text}
            </span>
          </span>
        ))}
      </span>
    </label>
  );
}
