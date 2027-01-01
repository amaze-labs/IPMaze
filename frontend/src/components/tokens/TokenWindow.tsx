import { useCallback, useId, useMemo, useState } from "react";
import { Building2, ChevronDown, ChevronRight, Key, ShieldMinus, User } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import type { SiteLimit, TokenLimitCatalogue, TokenLimitKind, TokenLimits, TokenPurposeKey, TokenWorkspaces } from "@/api/schemas";
import { useTenant } from "@/auth/TenantContext";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { eyebrow } from "@/components/common/Section";
import { Segmented } from "@/components/common/Segmented";
import { SitesFact, SitesField } from "@/components/tenants/SiteLimit";
import { ExpiryField, expiresAt, expiryOf, isPast, isSameExpiry, type Expiry } from "@/components/tokens/ExpiryField";
import { AccessSwitch } from "@/components/tokens/levels";
import { RecordActions } from "@/components/tokens/RecordActions";
import { ServiceTokenLinks } from "@/components/tokens/ServiceTokenLinks";
import { BriefLimits, LimitsSummary } from "@/components/tokens/summary";
import { TokenLimitsJson } from "@/components/tokens/TokenLimitsJson";
import { TokenLimitsMap } from "@/components/tokens/TokenLimitsMap";
import { TokenPreview } from "@/components/tokens/TokenPreview";
import { useTokenLimits } from "@/components/tokens/useTokenLimits";
import { isNowhere, sameWorkspaces, WorkspacesField, type WorksIn } from "@/components/tokens/WorkspacesField";
import { Button } from "@/components/ui/Button";
import { fieldLabel, TextInput } from "@/components/ui/fields";
import { Modal, ModalBody, ModalError, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { canSeeOf, limitOf, sameLimit, seesNothing, type CanSee } from "@/lib/siteLimit";
import { changes, forReader, propertiesOf, sameChoice, spelledOut, type Catalogue, type Choice } from "@/lib/tokenLimits";
import { cn } from "@/lib/utils";

const KIND_GROUPS: { title: "oftenPrivate" | "usuallyNeeded"; kinds: TokenLimitKind[] }[] = [
  { title: "oftenPrivate", kinds: ["names", "notes", "location", "ids", "public", "secrets"] },
  { title: "usuallyNeeded", kinds: ["private", "details", "links"] },
];

/** A token that can write starts from a purpose that does. */
const purposesOf = (catalogue: Catalogue) =>
  catalogue.readOnly
    ? catalogue.purposes
    : [...catalogue.purposes].sort((a, b) => Number(!!b.limits && changes(b.limits)) - Number(!!a.limits && changes(a.limits)));

/** What a token is made of. `limits` null = everything, `expires_at` null =
 *  never, `workspaces` null = every one. */
export interface TokenValues {
  name: string;
  readOnly: boolean;
  limits: TokenLimits | null;
  expires_at: string | null;
  workspaces: TokenWorkspaces | null;
  /** The sites a service token is kept to (#742); a personal one has none of
   *  its own. */
  sites?: SiteLimit | null;
}

interface TokenWindowProps {
  isOpen: boolean;
  onClose: () => void;
  /** The token that changes; absent = a new one. */
  token?: Pick<TokenValues, "name" | "readOnly"> & {
    limits?: TokenLimits | null;
    expires_at?: string | null;
    workspaces?: TokenWorkspaces | null;
    sites?: SiteLimit | null;
  };
  /** The workspace a service token belongs to; absent = a personal token. */
  tenant?: { id: string; name: string };
  /** A link leaves the dialog this one was opened from. */
  onLeave?: () => void;
  /** `changed` holds only what differs from the token: what somebody else
   *  changed meanwhile is not written over. */
  onSubmit: (values: TokenValues, changed: Partial<TokenValues>) => void;
  isPending: boolean;
  error?: string | null;
}

/** The one place a token is made and changed (#688, #741), of a person or of a
 *  service: its name, where it works, whether it writes and until when. Then
 *  what it can see: what it is for, each kind of information and what it does
 *  with whole records, next to what the token would get; a personal one has
 *  that folded. Advanced says the same choices property by property, as a map
 *  or as JSON. */
export function TokenWindow({ isOpen, onClose, ...rest }: TokenWindowProps) {
  const { t } = useTranslation("tokenLimits");
  const { data, isError } = useTokenLimits(isOpen);
  const [unfolded, setUnfolded] = useState(false);
  const wide = !!rest.tenant || unfolded;
  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(o) => !o && onClose()}
      size={wide ? "xl" : "md"}
      className={wide ? "sm:h-[85vh]" : undefined}
    >
      {data ? (
        <WindowContent known={data} onClose={onClose} limitsOpen={wide} onFold={() => setUnfolded(!unfolded)} {...rest} />
      ) : (
        <>
          <Header {...rest} />
          <ModalBody>{isError && <ModalError>{t("loadFailed")}</ModalError>}</ModalBody>
        </>
      )}
    </Modal>
  );
}

function Header({ token, tenant }: Pick<TokenWindowProps, "token" | "tenant">) {
  const { t } = useTranslation("tokenLimits");
  return (
    <ModalHeader
      icon={Key}
      title={t(token ? "title.edit" : tenant ? "title.newService" : "title.newPersonal")}
      context={[tenant?.name, token?.name].filter(Boolean).join(" · ") || undefined}
    />
  );
}

function WindowContent({
  known,
  token,
  tenant,
  limitsOpen,
  onFold,
  onLeave,
  onClose,
  onSubmit,
  isPending,
  error,
}: Omit<TokenWindowProps, "isOpen"> & { known: TokenLimitCatalogue; limitsOpen: boolean; onFold: () => void }) {
  const { t } = useTranslation(["tokenLimits", "common"]);
  const { activeTenantId, hasPersonal } = useTenant();
  const panel = useId();
  const [readOnly, setReadOnly] = useState(token?.readOnly ?? true);
  const catalogue: Catalogue = useMemo(() => (readOnly ? forReader(known) : known), [known, readOnly]);
  const purposes = purposesOf(catalogue);
  const stored: Choice = token?.limits ?? null;

  const [name, setName] = useState(token?.name ?? "");
  const [expiry, setExpiry] = useState<Expiry>(() => expiryOf(token?.expires_at));
  const [worksIn, setWorksIn] = useState<WorksIn>(() => {
    // The workspace that is open; an account with none is left with "every".
    const open = { personal: activeTenantId === null && hasPersonal, tenant_ids: activeTenantId ? [activeTenantId] : [] };
    if (token) return { every: !token.workspaces, picked: token.workspaces ?? open };
    return { every: activeTenantId === null && !hasPersonal, picked: open };
  });

  const [canSee, setCanSee] = useState<CanSee>(() => canSeeOf(token?.sites));
  const [tries, setTries] = useState(0);

  const matching = (c: Catalogue, value: Choice) => purposesOf(c).find((p) => sameChoice(c, p.limits, value))?.key ?? null;
  // Null: limits that are nobody's preset. A personal token starts with
  // everything, its limits being folded.
  const [purpose, setPurpose] = useState<TokenPurposeKey | null>(() =>
    token || !tenant ? matching(catalogue, stored) : purposes[0].key,
  );
  const base: Choice = purpose ? (purposes.find((p) => p.key === purpose)?.limits ?? null) : stored;
  const [choice, setChoice] = useState<Choice>(base);
  const [view, setView] = useState<"guided" | "advanced">("guided");
  const [format, setFormat] = useState<"map" | "json">("map");
  const [invalid, setInvalid] = useState(false);
  const [resets, setResets] = useState(0); // the JSON starts again from the reset choice
  const onInvalid = useCallback((v: boolean) => setInvalid(v), []);
  const [confirmLower, setConfirmLower] = useState(false);

  const all = propertiesOf(catalogue);
  const custom = !sameChoice(catalogue, choice, base);
  const empty = choice !== null && Object.values(choice.areas).every((a) => !a);

  const restart = () => {
    setInvalid(false);
    setResets((n) => n + 1);
  };
  const switchAccess = (reads: boolean) => {
    const next = reads ? forReader(known) : known;
    setReadOnly(reads);
    restart();
    // A token that exists keeps what it sees: only its writing goes.
    if (token) return setPurpose(matching(next, choice));
    // The purpose stays when it fits; a choice made by hand always does.
    const options = purposesOf(next);
    const kept = options.find((p) => p.key === purpose && (reads || !p.limits || changes(p.limits))) ?? options[0];
    setPurpose(kept.key);
    setChoice(custom ? choice && spelledOut(next, choice) : kept.limits);
  };

  const until = expiresAt(expiry);
  const values: TokenValues = {
    name: name.trim(),
    readOnly,
    limits: choice && spelledOut(catalogue, choice),
    expires_at: until?.toISOString() ?? null,
    workspaces: worksIn.every ? null : worksIn.picked,
    ...(tenant && { sites: limitOf(canSee) }),
  };
  const changed: Partial<TokenValues> = {};
  if (token) {
    if (values.name !== token.name) changed.name = values.name;
    if (readOnly !== token.readOnly) changed.readOnly = readOnly;
    if (!sameChoice(catalogue, choice, stored)) changed.limits = values.limits;
    if (!isSameExpiry(expiry, expiryOf(token.expires_at))) changed.expires_at = values.expires_at;
    if (!tenant && !sameWorkspaces(values.workspaces, token.workspaces ?? null)) changed.workspaces = values.workspaces;
    if (tenant && !sameLimit(limitOf(canSee), token.sites ?? null)) changed.sites = limitOf(canSee);
  }
  // The list a token was left with when its owner went out of every workspace
  // in it: not a mistake of this form.
  const emptied = !!token?.workspaces && isNowhere({ every: false, picked: token.workspaces });
  // The same for a service token, whose sites were all deleted.
  const siteless = token?.sites?.site_ids.length === 0;
  const isSiteMissing = !!tenant && !siteless && seesNothing(canSee);
  const canSubmit =
    !!values.name &&
    !invalid &&
    !empty &&
    until !== undefined &&
    !isPast(expiry) &&
    (!!tenant || emptied || !isNowhere(worksIn)) &&
    (!token || Object.keys(changed).length > 0);

  const pick = (key: TokenPurposeKey, limits: Choice) => {
    setPurpose(key);
    setChoice(limits);
    restart();
  };

  const access = (
    <div>
      <p className={fieldLabel}>{t("access.label")}</p>
      <Segmented
        label={t("access.label")}
        value={readOnly ? "read" : "write"}
        onChange={(id) => (id === "read") !== readOnly && switchAccess(id === "read")}
        options={[
          { id: "read", label: t("access.read") },
          { id: "write", label: t("access.readWrite"), isDisabled: !!token?.readOnly },
        ]}
      />
      {token?.readOnly && <p className="mt-2 pl-1 text-xs text-default-500">{t("access.fixed")}</p>}
    </div>
  );

  const limits = (
    <div className="space-y-5">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <p id={`${panel}-purpose`} className={cn(fieldLabel, "!mb-0")}>{t("purpose")}</p>
          <Segmented
            size="sm"
            label={t("view.label")}
            value={view}
            onChange={setView}
            options={[
              { id: "guided", label: t("view.guided") },
              { id: "advanced", label: t("view.advanced") },
            ]}
          />
        </div>
        <div role="group" aria-labelledby={`${panel}-purpose`} className="flex flex-wrap gap-2">
          {purposes.map((p) => {
            const on = p.key === purpose && !custom;
            return (
              <button
                key={p.key}
                type="button"
                aria-pressed={on}
                onClick={() => pick(p.key, p.limits)}
                className={cn(
                  "rounded-full border px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60",
                  on
                    ? "border-primary/50 bg-primary/15 text-foreground"
                    : "border-foreground/[0.08] text-default-500 hover:text-foreground",
                )}
              >
                {t(`purposes.${p.key}.title`)}
              </button>
            );
          })}
          {(custom || !purpose) && (
            <span className="rounded-full border border-dashed border-primary/50 px-3 py-1.5 text-xs font-medium">
              {t("purposes.custom")}
            </span>
          )}
        </div>
        {purpose && !custom && (
          <p className="text-xs text-default-500">
            {t(purpose === "everything" && !readOnly ? "purposes.everything.hintWrites" : `purposes.${purpose}.hint`)}
          </p>
        )}
      </div>

      {view === "guided" ? (
        <>
          {/* Side by side while a kind is only read or not: writing makes its
              switch as wide as the column. */}
          <div className={cn("grid gap-x-8 gap-y-5", readOnly && "sm:grid-cols-2")}>
            {KIND_GROUPS.map((group) => (
              <section key={group.title} className="@container min-w-0">
                <h3 className={eyebrow}>{t(group.title)}</h3>
                <div className="mt-1 divide-y divide-foreground/[0.06]">
                  {group.kinds.map((kind) => (
                    <div key={kind} className="py-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                        <p className="text-sm">{t(`kinds.${kind}.title`)}</p>
                        <AccessSwitch
                          label={t(`kinds.${kind}.title`)}
                          props={all.filter((p) => p.kind === kind)}
                          catalogue={catalogue}
                          choice={choice}
                          onChange={setChoice}
                        />
                      </div>
                      <p className="mt-1 text-xs text-default-500">
                        {t(`kinds.${kind}.hint`)}
                        {kind === "secrets" && !readOnly && `. ${t("kinds.secrets.write")}`}
                      </p>
                    </div>
                  ))}
                </div>
              </section>
            ))}
          </div>
          {!readOnly && (
            <section className="space-y-3">
              <h3 className={eyebrow}>{t("records.title")}</h3>
              <RecordActions
                catalogue={catalogue}
                choice={choice}
                areas={catalogue.areas.map((a) => a.key)}
                onChange={setChoice}
              />
            </section>
          )}
        </>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Segmented
              size="sm"
              label={t("view.advanced")}
              value={format}
              onChange={setFormat}
              options={[
                { id: "map", label: t("view.map") },
                { id: "json", label: t("view.json") },
              ]}
            />
            {(custom || invalid) && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onPress={() => {
                  setChoice(base);
                  restart();
                }}
              >
                {purpose ? t("reset", { purpose: t(`purposes.${purpose}.title`) }) : t("undo")}
              </Button>
            )}
          </div>
          {format === "map" ? (
            <TokenLimitsMap catalogue={catalogue} choice={choice} onChange={setChoice} />
          ) : (
            <TokenLimitsJson key={resets} catalogue={catalogue} choice={choice} onChange={setChoice} onInvalid={onInvalid} />
          )}
        </div>
      )}
    </div>
  );

  const previewed = limitsOpen && view === "guided";
  const Chevron = limitsOpen ? ChevronDown : ChevronRight;
  return (
    <>
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          e.stopPropagation(); // a portal still bubbles to the form that opened it
          if (!canSubmit || isPending) return;
          if (isSiteMissing) return setTries((n) => n + 1);
          if (changed.readOnly) setConfirmLower(true);
          else onSubmit(values, changed);
        }}
      >
        <Header token={token} tenant={tenant} />
        <ModalBody className="py-5">
          <div className={cn("grid grid-cols-1 items-start gap-5", previewed && "min-[900px]:grid-cols-[minmax(0,1fr)_20rem]")}>
            <div className="min-w-0 space-y-5">
              {token ? (
                <p className="text-xs leading-relaxed text-default-500">{t("editHint")}</p>
              ) : (
                <Note tenant={tenant} onLeave={onLeave} />
              )}
              <div className={cn(tenant && "flex flex-col gap-5 sm:flex-row")}>
                <TextInput
                  label={t("name")}
                  placeholder={token ? undefined : t(tenant ? "namePlaceholder" : "namePlaceholderPersonal")}
                  className="min-w-0 flex-1"
                  value={name}
                  onValueChange={setName}
                  maxLength={120}
                  autoFocus={!token}
                />
                {tenant && access}
              </div>
              {!tenant && <WorkspacesField value={worksIn} emptied={emptied} onChange={setWorksIn} />}
              {!tenant && access}
              {tenant && <SitesField value={canSee} emptied={siteless} tries={tries} onChange={setCanSee} />}
              <ExpiryField value={expiry} stored={token?.expires_at} onChange={setExpiry} />
              {tenant ? (
                limits
              ) : (
                <section className="rounded-[14px] border border-foreground/[0.08]">
                  <button
                    type="button"
                    aria-expanded={limitsOpen}
                    aria-controls={panel}
                    onClick={onFold}
                    className="flex min-h-[46px] w-full items-center gap-2.5 rounded-[14px] px-3.5 py-2.5 text-left text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60"
                  >
                    <Chevron size={15} aria-hidden className="shrink-0 text-default-500" />
                    <span className="font-medium">{t("limit.title")}</span>
                    <span className="ml-auto text-right text-xs text-default-500">
                      <BriefLimits catalogue={catalogue} choice={choice} />
                    </span>
                  </button>
                  {limitsOpen && <div id={panel} className="border-t border-foreground/[0.08] p-3.5 sm:p-4">{limits}</div>}
                </section>
              )}
            </div>
            {previewed && (
              <div className="min-w-0 min-[900px]:sticky min-[900px]:top-0">
                <TokenPreview catalogue={catalogue} choice={choice} sites={limitOf(canSee)} tenant={tenant?.id} />
              </div>
            )}
          </div>
        </ModalBody>
        <ModalFooter className="flex-col max-sm:items-stretch sm:flex-row sm:flex-nowrap sm:items-center sm:justify-between">
          <div className="min-w-0 text-xs text-default-500">
            {error ? (
              <ModalError>{error}</ModalError>
            ) : empty ? (
              t("summary.nothing")
            ) : (
              limitsOpen && (
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  <div><LimitsSummary catalogue={catalogue} choice={choice} /></div>
                  {!canSee.every && !isSiteMissing && <SitesFact sites={canSee} />}
                </div>
              )
            )}
          </div>
          <div className="flex shrink-0 justify-end gap-2">
            <Button type="button" variant="outline" onPress={onClose}>{t("common:actions.cancel")}</Button>
            <Button type="submit" isLoading={isPending} isDisabled={!canSubmit}>
              {t(token ? "common:actions.save" : "create")}
            </Button>
          </div>
        </ModalFooter>
      </form>

      {/* Never the other way (#386): a token that reads writes no more. */}
      <ConfirmDialog
        isOpen={confirmLower}
        onClose={() => setConfirmLower(false)}
        onConfirm={() => {
          setConfirmLower(false);
          onSubmit(values, changed);
        }}
        title={
          <Trans t={t} i18nKey="lower.title" values={{ name: token?.name }} components={{ mono: <span className="font-mono" /> }} />
        }
        description={t("lower.body")}
        confirmLabel={t("lower.confirm")}
        cancelLabel={t("common:actions.cancel")}
        variant="warning"
        icon={<ShieldMinus size={18} strokeWidth={2} />}
      />
    </>
  );
}

/** Who a new token is: the person who makes it, or the workspace. */
function Note({ tenant, onLeave }: Pick<TokenWindowProps, "tenant" | "onLeave">) {
  const { t } = useTranslation("tokenLimits");
  const Icon = tenant ? Building2 : User;
  return (
    <div className="flex gap-3 rounded-[14px] border border-primary/[0.28] bg-primary/[0.07] px-4 py-3.5 text-[13px] leading-relaxed">
      <Icon size={17} aria-hidden className="mt-0.5 shrink-0 text-link" />
      {tenant ? (
        <p>{t("note.tenant", { name: tenant.name })}</p>
      ) : (
        <div className="min-w-0 space-y-1.5">
          <p className="text-sm font-semibold">{t("note.title")}</p>
          <p>{t("note.body")}</p>
          <ServiceTokenLinks where="note" onLeave={() => onLeave?.()} />
        </div>
      )}
    </div>
  );
}
