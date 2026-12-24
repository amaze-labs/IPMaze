/**
 * The public addresses of a line or of a machine (#610), typed one at a time
 * as the DNS servers of a network are. It reads and writes the whole list; the
 * form asks `commit()` at Save for what is still being typed.
 */
import { useImperativeHandle, useState, type Ref } from "react";
import { Plus } from "lucide-react";
import { toast } from "@heroui/react";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { formatApiError } from "@/api/client";
import { createPublicAddress, updatePublicAddress } from "@/api/endpoints/publicAddresses";
import { listSites, listSitesOverview, SITES_OVERVIEW_KEY } from "@/api/endpoints/sites";
import type { Site } from "@/api/schemas";

import { ChipInput, chipPreset } from "@/components/common/ChipInput";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { CopyableValue } from "@/components/common/CopyableValue";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { PublicAddressHint } from "@/components/common/PublicAddressHint";
import { fieldLabel, fieldLabelSuffix } from "@/components/ui/fields";
import i18n from "@/i18n";
import { ERROR_TOAST_MS } from "@/lib/mutationErrors";
import { holderName, publicAddressHint, usePublicAddressSite, type PublicAddressContext } from "@/lib/publicAddressHint";
import { extraPublicAddresses, parsePublicAddress, publicAddressesText } from "@/lib/publicAddresses";

export interface PublicAddressesHandle {
  /** The list with the text left in the input; null = that text can't be
   *  added (the field says why), so the form stops there. */
  commit: () => string[] | null;
}

/** How many free addresses are offered at once. */
const OFFERED = 8;

export function PublicAddressesField({
  value,
  onChange,
  on,
  siteId,
  self,
  ownIp,
  recorded = [],
  isDisabled = false,
  askSite,
  ref,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  on: "line" | "machine";
  /** Where it is checked against; null = no site can be told. */
  siteId: string | null | undefined;
  self?: PublicAddressContext["self"];
  /** The machine's own IP: never offered again. */
  ownIp?: string | null;
  /** The line's addresses as they are recorded, not the ones just typed. */
  recorded?: string[];
  isDisabled?: boolean;
  /** When nothing says the site (a machine on no network): the field asks. */
  askSite?: { value: string; onChange: (siteId: string) => void; missing: boolean } | null;
  ref?: Ref<PublicAddressesHandle>;
}) {
  const { t } = useTranslation(["publicAddresses", "appliances", "common"]);
  const site = usePublicAddressSite(siteId);
  const sites = useQuery({ queryKey: ["sites"], queryFn: listSites, enabled: !!askSite });
  const [draft, setDraft] = useState("");
  const [entered, setEntered] = useState(false);
  const [asking, setAsking] = useState<{ address: string; name?: string } | null>(null);
  const context: PublicAddressContext = { site, on, self, listed: value };

  const commit = (): string[] | null => {
    if (!draft.trim()) return value;
    // A pasted list is added value by value; what can't be stays to be corrected.
    const next = [...value];
    const refused: string[] = [];
    for (const text of draft.split(/[\s,;]+/).filter(Boolean)) {
      const values = parsePublicAddress(text);
      if (!values || publicAddressHint(text, { ...context, listed: next }, true)?.tone === "error") refused.push(text);
      // On a line `198.51.100.25/30` is two: the subnet and the IP in it.
      else next.push(...values.filter((v) => !next.includes(v)));
    }
    if (next.length > value.length) onChange(next);
    setDraft(refused.join(" "));
    setEntered(refused.length > 0);
    return refused.length ? null : next;
  };
  useImperativeHandle(ref, () => ({ commit }));

  const remove = (address: string) => onChange(value.filter((a) => a !== address));
  // Off its line an address is deleted: the machine that has it is asked about
  // first. With no site to read (not loaded, a router at none) one may have it.
  const askOrRemove = (address: string) => {
    const row = on === "line" ? site?.public_addresses.find((r) => r.address === address && r.holder) : undefined;
    if (row?.holder && row.holder.ip !== address && row.uplink_id === self?.uplinkId) setAsking({ address, name: holderName(row.holder) });
    else if (on === "line" && !site && recorded.includes(address)) setAsking({ address });
    else remove(address);
  };

  // Single addresses only: a subnet, a line's /30 say, is nothing to put on a machine.
  const free =
    on === "machine" && !isDisabled
      ? (site?.public_addresses ?? []).filter(
          (r) =>
            r.id &&
            !r.holder &&
            !r.address.includes("/") &&
            r.address !== ownIp &&
            !value.includes(r.address) &&
            r.address.includes(draft.trim().toLowerCase())
        )
      : [];
  const offered = free.slice(0, OFFERED);

  return (
    <div>
      {askSite && (
        <div className="mb-3">
          <label htmlFor="public-site" className={fieldLabel}>
            {t("field.site")}
          </label>
          <EntityAutocomplete<Site>
            id="public-site"
            ariaLabel={t("field.site")}
            items={sites.data ?? []}
            value={askSite.value}
            onChange={(id) => askSite.onChange(id ?? "")}
            getKey={(s) => s.id}
            searchText={(s) => s.name}
            getLabel={(s) => s.name}
            getTitle={(s) => s.name}
            isInvalid={askSite.missing}
            errorMessage={t("field.siteMissing")}
          />
          <p className="mt-1 pl-1 text-[11px] text-default-500">{t("field.siteHint")}</p>
        </div>
      )}
      <label className={fieldLabel}>
        {t("title")} <span className={fieldLabelSuffix}>{t("appliances:portForm.optional")}</span>
      </label>
      <div className="flex flex-col gap-1.5">
        <ChipInput
          values={value}
          draft={draft}
          onDraftChange={(text) => {
            setDraft(text);
            setEntered(false);
          }}
          onCommit={commit}
          onRemove={askOrRemove}
          removeLabel={(address) => t("field.remove", { address })}
          disabled={isDisabled}
          aria-label={t("title")}
          placeholder={t("field.placeholder")}
        />
      </div>
      <PublicAddressHint value={draft} context={context} entered={entered} />
      <p className="mt-1 pl-1 text-[11px] text-default-500">{t(on === "line" ? "field.lineHint" : "field.machineHint")}</p>
      {offered.length > 0 && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {offered.map((r) => (
            <button key={r.address} type="button" onClick={() => onChange([...value, r.address])} className={`${chipPreset} max-sm:min-h-10`}>
              <Plus size={10} aria-hidden />
              {r.address}
            </button>
          ))}
          {free.length > OFFERED && (
            <span className="text-[11px] text-default-500">{t("common:morePublicAddresses", { count: free.length - OFFERED })}</span>
          )}
        </div>
      )}
      <ConfirmDialog
        isOpen={!!asking}
        onClose={() => setAsking(null)}
        onConfirm={() => {
          if (asking) remove(asking.address);
          setAsking(null);
        }}
        title={t("field.takeOffTitle", { address: asking?.address })}
        description={asking?.name ? t("field.takeOffText", { name: asking.name }) : t("field.takeOffAny")}
        confirmLabel={t("field.takeOff")}
        cancelLabel={t("field.keep")}
        variant="warning"
      />
    </div>
  );
}

/** At a site only the form can ask for: what the machine doesn't have yet is
 *  recorded there; what it had goes with its save, `list` only when one was
 *  taken off. */
export function splitPublicAddresses(typed: string[], had: string[], ownIp: string | null | undefined) {
  const added = typed.filter((a) => !had.includes(a));
  const removed = extraPublicAddresses(ownIp, had).some((a) => !typed.includes(a));
  return { added, list: removed ? typed.filter((a) => had.includes(a)) : undefined };
}

/** For a form that had to ask for the site (#610): the addresses one by one,
 *  after the machine is saved. It stays saved whatever happens to them; each
 *  one that isn't recorded is named. */
export async function recordPublicAddresses(
  queryClient: QueryClient,
  addresses: string[],
  siteId: string,
  holder: { interface_id: string } | { vip_id: string }
): Promise<void> {
  // Asked now, not from the cache: whoever has one must not lose it.
  const overviews = await queryClient
    .fetchQuery({ queryKey: SITES_OVERVIEW_KEY, queryFn: listSitesOverview, staleTime: 0 })
    .catch(() => []);
  const rows = overviews.find((s) => s.site_id === siteId)?.public_addresses ?? [];
  for (const address of addresses) {
    // Recorded at the site and on nobody: that record goes on the machine.
    const free = rows.find((r) => r.address === address && r.id && !r.holder);
    try {
      if (free?.id) await updatePublicAddress(free.id, holder);
      else await createPublicAddress({ address, site_id: siteId, ...holder });
    } catch (err) {
      const reason = formatApiError(err);
      toast.danger(i18n.t("common:publicAddressNotRecorded", { address, reason }), { timeout: ERROR_TOAST_MS });
    }
  }
}

/** `· public 203.0.113.50` after a machine's own IP; nothing when it has no
 *  other. `alone`: the machine has no IP of its own, so the public one leads.
 *  `copy` where the page shows one address at a time. */
export function PublicOf({
  ip,
  addresses,
  copy = false,
  alone = false,
  className = "",
}: {
  ip: string | null | undefined;
  addresses: string[];
  copy?: boolean;
  alone?: boolean;
  className?: string;
}) {
  const { t } = useTranslation("common");
  const extra = extraPublicAddresses(ip, addresses);
  const text = publicAddressesText(extra);
  if (!text) return null;
  const value =
    copy && extra.length === 1 ? (
      <CopyableValue value={extra[0]} kind="IP" className="font-mono tabular-nums text-foreground" />
    ) : (
      <span className="font-mono tabular-nums text-foreground">{text}</span>
    );
  return (
    <span className={`min-w-0 truncate text-default-400 ${className}`} title={extra.join(", ")}>
      {alone ? (
        <>
          {value} <span className="font-sans text-[11px]">{t("publicWord")}</span>
        </>
      ) : (
        <>
          · {t("publicWord")} {value}
        </>
      )}
    </span>
  );
}
