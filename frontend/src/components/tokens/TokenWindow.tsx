import { useCallback, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Cable, Cpu, EyeOff, FilePlus, FileText, Globe, Key, ListChecks, MapPin, Network, SlidersHorizontal, Tag, type LucideIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import { getTokenLimits } from "@/api/endpoints/tokenLimits";
import type { TokenLimitCatalogue, TokenLimitKind, TokenLimits, TokenPurposeKey } from "@/api/schemas";
import { Segmented } from "@/components/common/Segmented";
import { AccessSwitch } from "@/components/tokens/levels";
import { RecordActions } from "@/components/tokens/RecordActions";
import { LimitsSummary } from "@/components/tokens/summary";
import { TokenLimitsJson } from "@/components/tokens/TokenLimitsJson";
import { TokenLimitsMap } from "@/components/tokens/TokenLimitsMap";
import { TokenPreview } from "@/components/tokens/TokenPreview";
import { Button } from "@/components/ui/Button";
import { fieldLabel, TextInput } from "@/components/ui/fields";
import {
  Modal, ModalBody, ModalColumns, ModalError, ModalFooter, ModalHeader, ModalSection, modalSection,
} from "@/components/ui/Modal";
import { changes, forReader, propertiesOf, sameChoice, spelledOut, type Catalogue, type Choice } from "@/lib/tokenLimits";
import { cn } from "@/lib/utils";

const KIND_GROUPS: { title: "oftenPrivate" | "usuallyNeeded"; icon: LucideIcon; kinds: { kind: TokenLimitKind; icon: LucideIcon }[] }[] = [
  {
    title: "oftenPrivate",
    icon: EyeOff,
    kinds: [
      { kind: "names", icon: Tag },
      { kind: "notes", icon: FileText },
      { kind: "location", icon: MapPin },
      { kind: "ids", icon: Cpu },
      { kind: "public", icon: Globe },
      { kind: "secrets", icon: Key },
    ],
  },
  {
    title: "usuallyNeeded",
    icon: ListChecks,
    kinds: [
      { kind: "private", icon: Network },
      { kind: "details", icon: SlidersHorizontal },
      { kind: "links", icon: Cable },
    ],
  },
];

export const useTokenLimits = (enabled = true) =>
  useQuery({ queryKey: ["token-limits"], queryFn: getTokenLimits, staleTime: Infinity, enabled });

/** A token that can write starts from a purpose that does. */
const purposesOf = (catalogue: Catalogue) =>
  catalogue.readOnly
    ? catalogue.purposes
    : [...catalogue.purposes].sort((a, b) => Number(!!b.limits && changes(b.limits)) - Number(!!a.limits && changes(a.limits)));

interface TokenWindowProps {
  isOpen: boolean;
  onClose: () => void;
  /** The token whose limits change; absent = a new token. One that is
   *  `readOnly` never writes: nothing here offers it. */
  token?: { name: string; limits?: TokenLimits | null; readOnly: boolean };
  /** The workspace a service token belongs to: the preview reads it. */
  tenant?: string;
  /** `limits` null = everything. */
  onSubmit: (value: { name: string; readOnly: boolean; limits: TokenLimits | null }) => void;
  isPending: boolean;
  error?: string | null;
}

/** The one place a token is made and changed (#688): whether it writes, what
 *  it is for, then each kind of information and what it does with whole
 *  records, next to what the token would get. Advanced says the same choices
 *  property by property, as a map or as JSON. */
export function TokenWindow({ isOpen, onClose, ...rest }: TokenWindowProps) {
  const { t } = useTranslation("tokenLimits");
  const { data, isError } = useTokenLimits(isOpen);
  return (
    <Modal isOpen={isOpen} onOpenChange={(o) => !o && onClose()} size="xl" className="sm:h-[85vh]">
      {data ? (
        <WindowContent known={data} onClose={onClose} {...rest} />
      ) : (
        <>
          <ModalHeader icon={Key} title={t(rest.token ? "title.edit" : "title.new")} />
          <ModalBody>{isError && <ModalError>{t("loadFailed")}</ModalError>}</ModalBody>
        </>
      )}
    </Modal>
  );
}

function WindowContent({
  known,
  token,
  tenant,
  onClose,
  onSubmit,
  isPending,
  error,
}: Omit<TokenWindowProps, "isOpen"> & { known: TokenLimitCatalogue }) {
  const { t } = useTranslation(["tokenLimits", "common"]);
  // Chosen once, with the token: one that reads never writes later.
  const [readOnly, setReadOnly] = useState(token?.readOnly ?? true);
  const catalogue: Catalogue = useMemo(() => (readOnly ? forReader(known) : known), [known, readOnly]);
  const purposes = purposesOf(catalogue);
  const stored: Choice = token?.limits ?? null;

  const [name, setName] = useState("");
  const [purpose, setPurpose] = useState<TokenPurposeKey | null>(
    // Null: a token whose limits are nobody's preset.
    (token ? purposes.find((p) => sameChoice(catalogue, p.limits, stored)) : purposes[0])?.key ?? null,
  );
  const base: Choice = purpose ? (purposes.find((p) => p.key === purpose)?.limits ?? null) : stored;
  const [choice, setChoice] = useState<Choice>(base);
  const [view, setView] = useState<"guided" | "advanced">("guided");
  const [format, setFormat] = useState<"map" | "json">("map");
  const [invalid, setInvalid] = useState(false);
  const [resets, setResets] = useState(0); // the JSON starts again from the reset choice
  const onInvalid = useCallback((v: boolean) => setInvalid(v), []);

  const all = propertiesOf(catalogue);
  const changed = !sameChoice(catalogue, choice, base);
  const empty = choice !== null && Object.values(choice.areas).every((a) => !a);
  const unchanged = !!token && sameChoice(catalogue, choice, stored);

  /** The purpose stays when it fits; a choice made by hand always does. */
  const switchAccess = (reads: boolean) => {
    const next = reads ? forReader(known) : known;
    const options = purposesOf(next);
    const kept = options.find((p) => p.key === purpose && (reads || !p.limits || changes(p.limits))) ?? options[0];
    setReadOnly(reads);
    setPurpose(kept.key);
    setChoice(changed ? choice && spelledOut(next, choice) : kept.limits);
    setInvalid(false);
    setResets((n) => n + 1);
  };

  const canSubmit = !invalid && !empty && !unchanged && (!!token || !!name.trim());

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        e.stopPropagation(); // a portal still bubbles to the form that opened it
        if (canSubmit && !isPending) {
          onSubmit({ name: name.trim(), readOnly, limits: choice && spelledOut(catalogue, choice) });
        }
      }}
    >
      <ModalHeader
        icon={Key}
        title={t(token ? "title.edit" : "title.new")}
        context={token?.name}
      />
      <ModalBody className="gap-5 py-5">
        <div className={cn("flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:justify-between", token ? "sm:items-center" : "sm:items-end")}>
          {token ? (
            <p className="max-w-prose text-xs leading-relaxed text-default-500">{t("editHint")}</p>
          ) : (
            <div className="flex flex-col gap-4 sm:flex-1 sm:flex-row sm:items-end">
              <TextInput
                label={t("name")}
                placeholder={t("namePlaceholder")}
                className="sm:min-w-48 sm:max-w-sm sm:flex-1"
                value={name}
                onValueChange={setName}
                maxLength={64}
                autoFocus
              />
              <Segmented
                label={t("access.label")}
                value={readOnly ? "read" : "write"}
                onChange={(id) => (id === "read") !== readOnly && switchAccess(id === "read")}
                className="self-start sm:self-auto"
                options={[
                  { id: "read", label: t("access.read") },
                  { id: "write", label: t("access.write") },
                ]}
              />
            </div>
          )}
          <Segmented
            label={t("view.label")}
            value={view}
            onChange={setView}
            className="self-start sm:self-auto"
            options={[
              { id: "guided", label: t("view.guided") },
              { id: "advanced", label: t("view.advanced") },
            ]}
          />
        </div>

        <div className="space-y-2">
          <p id="token-purpose" className={fieldLabel}>{t("purpose")}</p>
          <div role="group" aria-labelledby="token-purpose" className="flex flex-wrap gap-2">
            {purposes.map((p) => {
              const on = p.key === purpose && !changed;
              return (
                <button
                  key={p.key}
                  type="button"
                  aria-pressed={on}
                  onClick={() => {
                    setPurpose(p.key);
                    setChoice(p.limits);
                    setInvalid(false);
                    setResets((n) => n + 1);
                  }}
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
            {(changed || !purpose) && (
              <span className="rounded-full border border-dashed border-primary/50 px-3 py-1.5 text-xs font-medium">
                {t("purposes.custom")}
              </span>
            )}
          </div>
          {purpose && !changed && <p className="text-xs text-default-500">{t(purpose === "everything" && !readOnly ? "purposes.everything.hintWrites" : `purposes.${purpose}.hint`)}</p>}
        </div>

        {view === "guided" ? (
          <ModalColumns at="lg" className="min-[900px]:grid-cols-[minmax(0,1fr)_20rem]">
            <div className="space-y-5">
              {KIND_GROUPS.map((group) => (
                <ModalSection key={group.title} icon={group.icon} title={t(group.title)}>
                  <div className="@container -my-2.5">
                  {group.kinds.map(({ kind, icon: Icon }) => (
                    <div key={kind} className="flex flex-col gap-2 py-2.5 @lg:flex-row @lg:items-center @lg:justify-between @lg:gap-4">
                      <div className="flex min-w-0 items-start gap-3">
                        <Icon size={15} className="mt-0.5 shrink-0 text-default-400" />
                        <div className="min-w-0">
                          <p className="text-sm">{t(`kinds.${kind}.title`)}</p>
                          <p className="text-xs text-default-500">
                            {t(`kinds.${kind}.hint`)}
                            {kind === "secrets" && !readOnly && `. ${t("kinds.secrets.write")}`}
                          </p>
                        </div>
                      </div>
                      <div className="@max-lg:pl-[27px]">
                        <AccessSwitch
                          label={t(`kinds.${kind}.title`)}
                          props={all.filter((p) => p.kind === kind)}
                          catalogue={catalogue}
                          choice={choice}
                          onChange={setChoice}
                        />
                      </div>
                    </div>
                  ))}
                  </div>
                </ModalSection>
              ))}
              {!readOnly && (
                <ModalSection icon={FilePlus} title={t("records.title")}>
                  <RecordActions
                    catalogue={catalogue}
                    choice={choice}
                    areas={catalogue.areas.map((a) => a.key)}
                    onChange={setChoice}
                  />
                </ModalSection>
              )}
            </div>
            <div className="min-[900px]:sticky min-[900px]:top-0">
              <TokenPreview catalogue={catalogue} choice={choice} tenant={tenant} />
            </div>
          </ModalColumns>
        ) : (
          <section className={modalSection}>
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
              {(changed || invalid) && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onPress={() => {
                    setChoice(base);
                    setInvalid(false);
                    setResets((n) => n + 1);
                  }}
                >
                  {purpose ? t("reset", { purpose: t(`purposes.${purpose}.title`) }) : t("undo")}
                </Button>
              )}
            </div>
            {format === "map" ? (
              <TokenLimitsMap catalogue={catalogue} choice={choice} onChange={setChoice} />
            ) : (
              <TokenLimitsJson
                key={resets}
                catalogue={catalogue}
                choice={choice}
                onChange={setChoice}
                onInvalid={onInvalid}
              />
            )}
          </section>
        )}
      </ModalBody>
      <ModalFooter className="flex-col max-sm:items-stretch sm:flex-row sm:flex-nowrap sm:items-center sm:justify-between">
        <div className="min-w-0 text-xs text-default-500">
          {error ? (
            <ModalError>{error}</ModalError>
          ) : empty ? (
            t("summary.nothing")
          ) : (
            <LimitsSummary catalogue={catalogue} choice={choice} />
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
  );
}
