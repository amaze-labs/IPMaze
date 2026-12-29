import { type FormEvent, type ReactNode, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  ArrowRight,
  Building2,
  Home,
  Key,
  type LucideIcon,
  Minus,
  ScrollText,
  ShieldCheck,
  Users,
  Zap,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import { formatApiError } from "@/api/client";
import { createTenant, listTenants } from "@/api/endpoints/tenants";
import { getMe } from "@/api/endpoints/users";
import {
  closePersonalWorkspace,
  convertPersonalToTenant,
  openPersonalWorkspace,
} from "@/api/endpoints/workspace";
import { TenantCreateSchema } from "@/api/schemas";
import { useAuth } from "@/auth/AuthContext";
import { useTenant } from "@/auth/TenantContext";
import { AuthShell, authButton } from "@/components/auth/AuthShell";
import { PendingInvitations } from "@/components/auth/PendingInvitations";
import { TextLink } from "@/components/auth/TextLink";
import { Button } from "@/components/ui/Button";
import { TextInput, fieldLabel } from "@/components/ui/fields";
import { usePageTitle } from "@/lib/pageTitle";
import { cn } from "@/lib/utils";

type Kind = "personal" | "tenant";

/** How an account starts (#735): a personal workspace, a tenant, or neither
 *  for now. Shown in place of the app at the first sign-in, and from the page
 *  of an account with no workspace to open, whose `onSkip` goes back to it. */
export function WorkspaceChoice({ onSkip }: { onSkip?: () => void }) {
  const { t } = useTranslation("auth");
  usePageTitle(t("choice.title"));
  const { refresh } = useAuth();
  const { enterWorkspace } = useTenant();
  const [kind, setKind] = useState<Kind | null>(null);
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string>();

  const start = useMutation({
    meta: { errorToast: false }, // shown above the button
    mutationFn: async (wanted: Kind | "skip") => {
      // Asked again first: another tab may have chosen already, and a second
      // answer would make a second tenant. One that asks for a two-factor the
      // account lacks is no place to start.
      const [me, tenants] = await Promise.all([getMe(), listTenants()]);
      if (tenants.some((x) => !x.mfa_blocked) || (me.personal_workspace && !me.needs_workspace_choice)) {
        return enterWorkspace(null);
      }
      if (wanted === "skip") {
        await closePersonalWorkspace();
        return refresh();
      }
      if (wanted === "personal") {
        await openPersonalWorkspace();
        return enterWorkspace(null);
      }
      const input = { name: name.trim() };
      const tenant = me.personal_workspace ? await convertPersonalToTenant(input) : await createTenant(input);
      return enterWorkspace(tenant.id);
    },
  });

  const choose = (next: Kind) => {
    setKind(next);
    start.reset();
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!kind || start.isPending) return;
    if (kind === "tenant") {
      const checked = TenantCreateSchema.shape.name.safeParse(name.trim());
      setNameError(checked.error?.issues[0]?.message);
      if (!checked.success) return;
    }
    start.mutate(kind);
  };

  return (
    <AuthShell width="lg" title={t("choice.title")} subtitle={t("choice.subtitle")}>
      <PendingInvitations />
      {/* Our own message under the field, not the browser's bubble. */}
      <form onSubmit={onSubmit} noValidate>
        <fieldset disabled={start.isPending} className="grid gap-4 md:grid-cols-[1fr_1.2fr]">
          <legend className="sr-only">{t("choice.title")}</legend>
          <Card
            kind="personal"
            icon={Home}
            selected={kind === "personal"}
            onSelect={choose}
            title={t("choice.personal.title")}
            tag={t("choice.personal.tag")}
            heading={t("choice.personal.heading")}
          >
            <Feature icon={Home} title={t("choice.personal.home")} text={t("choice.personal.homeText")} />
            <Feature icon={Zap} title={t("choice.personal.simple")} text={t("choice.personal.simpleText")} />
            <Feature icon={Key} title={t("choice.personal.keys")} text={t("choice.personal.keysText")} />
            <Limit>{t("choice.personal.notShared")}</Limit>
            <Limit>{t("choice.personal.noAudit")}</Limit>
          </Card>
          <Card
            kind="tenant"
            icon={Building2}
            selected={kind === "tenant"}
            onSelect={choose}
            title={t("choice.tenant.title")}
            tag={t("choice.tenant.tag")}
            heading={t("choice.tenant.heading")}
            field={
              kind === "tenant" && (
                <div className="px-5 md:px-6">
                  <label htmlFor="choice-tenant-name" className={fieldLabel}>
                    {t("choice.tenant.name")}
                  </label>
                  <TextInput
                    id="choice-tenant-name"
                    aria-label={t("choice.tenant.name")}
                    value={name}
                    onValueChange={(value) => {
                      setName(value);
                      setNameError(undefined);
                    }}
                    isRequired
                    isInvalid={!!nameError}
                    errorMessage={nameError}
                    maxLength={120}
                    autoComplete="organization"
                  />
                </div>
              )
            }
          >
            <Feature accent icon={Users} title={t("choice.tenant.team")} text={t("choice.tenant.teamText")} />
            <Feature accent icon={ScrollText} title={t("choice.tenant.audit")} text={t("choice.tenant.auditText")} />
            <Feature accent icon={ShieldCheck} title={t("choice.tenant.mfa")} text={t("choice.tenant.mfaText")} />
            <Feature accent icon={Key} title={t("choice.tenant.keys")} text={t("choice.tenant.keysText")} />
            <Limit>{t("choice.tenant.noPersonal")}</Limit>
          </Card>
        </fieldset>

        <div className="mx-auto mt-6 max-w-sm space-y-4">
          {start.isError && (
            <div
              role="alert"
              className="whitespace-pre-line rounded-lg border border-danger/20 bg-danger/10 px-3 py-2 text-xs text-danger animate-fade-in"
            >
              {formatApiError(start.error)}
            </div>
          )}
          <Button
            type="submit"
            variant="primary"
            size="lg"
            fullWidth
            className={authButton}
            isDisabled={!kind}
            isLoading={start.isPending}
            endContent={!start.isPending && <ArrowRight size={16} />}
          >
            {t(kind ? `choice.${kind}.submit` : "choice.continue")}
          </Button>
          <p className="text-center text-[13px] text-default-500">
            {t("choice.waiting")}{" "}
            <TextLink disabled={start.isPending} onClick={onSkip ?? (() => start.mutate("skip"))}>
              {t("choice.skip")}
            </TextLink>
          </p>
        </div>
      </form>
    </AuthShell>
  );
}

/** One way to start: a radio drawn as a card. Everything on it selects it but
 *  the field, which is why the card is two labels and not one around it all. */
function Card({
  kind,
  icon: Icon,
  selected,
  onSelect,
  title,
  tag,
  heading,
  field,
  children,
}: {
  kind: Kind;
  icon: LucideIcon;
  selected: boolean;
  onSelect: (kind: Kind) => void;
  title: string;
  tag: string;
  heading: string;
  field?: ReactNode;
  children: ReactNode;
}) {
  const id = `workspace-kind-${kind}`;
  const accent = kind === "tenant";
  return (
    <div
      className={cn(
        "relative flex flex-col rounded-2xl border backdrop-blur-2xl transition-shadow",
        "has-[input[type=radio]:focus-visible]:outline-2 has-[input[type=radio]:focus-visible]:outline-offset-4 has-[input[type=radio]:focus-visible]:outline-primary",
        accent ? "bg-linear-to-b from-primary/[0.13] to-content1/80 to-45%" : "bg-content1/80",
        selected
          ? "border-primary ring-1 ring-primary"
          : accent
            ? "border-primary/35 hover:border-primary/60"
            : "border-foreground/[0.08] hover:border-foreground/20",
      )}
    >
      <label htmlFor={id} className="flex cursor-pointer items-center gap-3 px-5 pt-5 md:px-6 md:pt-6">
        <span
          className={cn(
            "grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-foreground/[0.05]",
            accent || selected ? "text-link" : "text-default-600",
          )}
        >
          <Icon size={20} aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span id={`${id}-title`} className="text-base font-semibold text-foreground">
              {title}
            </span>
            <span
              className={cn(
                "rounded-full border px-2 py-0.5 text-xs font-medium",
                accent ? "border-primary/40 text-link" : "border-foreground/[0.08] text-default-600",
              )}
            >
              {tag}
            </span>
          </span>
          <span id={`${id}-heading`} className="block text-[13px] text-default-500">
            {heading}
          </span>
        </span>
        <input
          type="radio"
          id={id}
          name="workspace-kind"
          value={kind}
          checked={selected}
          onChange={() => onSelect(kind)}
          aria-labelledby={`${id}-title`}
          aria-describedby={`${id}-heading ${id}-list`}
          className="sr-only"
        />
        <span
          aria-hidden
          className={cn(
            "grid h-5 w-5 shrink-0 place-items-center rounded-full border-2",
            selected ? "border-primary bg-primary" : "border-default-400",
          )}
        >
          {selected && <span className="h-2 w-2 rounded-full bg-primary-foreground" />}
        </span>
      </label>
      {field && <div className="pt-4">{field}</div>}
      <label htmlFor={id} id={`${id}-list`} className="flex flex-1 cursor-pointer flex-col gap-3 px-5 pb-6 pt-5 md:px-6">
        {children}
      </label>
    </div>
  );
}

function Feature({ icon: Icon, title, text, accent }: { icon: LucideIcon; title: string; text: string; accent?: boolean }) {
  return (
    <span className="flex gap-2.5">
      <Icon size={16} className={cn("mt-0.5 shrink-0", accent ? "text-link" : "text-default-600")} aria-hidden />
      <span>
        <span className="block text-sm font-medium text-foreground">{title}</span>
        <span className="block text-[13px] text-default-500">{text}</span>
      </span>
    </span>
  );
}

function Limit({ children }: { children: string }) {
  return (
    <span className="flex gap-2.5 text-[13px] text-default-500">
      <Minus size={16} className="mt-0.5 shrink-0" aria-hidden />
      {children}
    </span>
  );
}
