import { useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Globe, Pencil, Plus, RadioTower, Trash2 } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import { deletePublicAddress } from "@/api/endpoints/publicAddresses";
import type { PublicAddressRow, SiteOverview, SiteUplink } from "@/api/schemas";
import { useSiteAccess } from "@/auth/siteAccess";
import { useTenant } from "@/auth/TenantContext";
import { Chip } from "@/components/common/Chip";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { CopyableValue } from "@/components/common/CopyableValue";
import { PublicAddressDialog, type PublicAddressDraft } from "@/components/common/PublicAddressDialog";
import { Section } from "@/components/common/Section";
import { SetUpLineDialog, type Subscription } from "@/components/common/SetUpLineDialog";
import { PathInline } from "@/components/inLine/parts";
import { Button } from "@/components/ui/Button";
import { locale } from "@/i18n";
import { portTag } from "@/lib/ports";
import { holderHref, holderName } from "@/lib/publicAddressHint";
import { addressContains, invalidatePublicAddresses } from "@/lib/publicAddresses";
import { shortAgo } from "@/lib/shortAgo";
import { uplinkDashed, uplinkKind, uplinkName, uplinkRole, uplinkSpeed } from "@/lib/uplinks";
import { useNow } from "@/lib/useNow";

export interface PublicAddressesSectionProps {
  uplinks: SiteUplink[];
  rows: PublicAddressRow[];
  /** What the site's agent reports: the site page only. */
  detected?: SiteOverview["detected"];
  /** Where an address added from here goes; null = no site can be told. */
  siteId?: string | null;
  /** The site page: what a first primary line starts with. */
  subscription?: Subscription;
  /** The site page of a cloud site: a machine has the address, no router's port. */
  cloud?: boolean;
  /** On a host's page: its own lines name only the interface. */
  hostId?: string;
  /** On an appliance's page: a line opens its port in the inspector. */
  onSelectPort?: (portId: string) => void;
}

const iconButton = "size-10 min-w-10 sm:size-7 sm:min-w-7";

/**
 * Public addresses (#610): the Internet lines (#361, #597), each with the
 * addresses that come in on it, then the ones on no line, then what the
 * speedtest agent reports and nothing records. The API composes and orders the
 * rows; this only draws them. Also the router's page, with its own lines.
 */
export function PublicAddressesSection({ uplinks, rows, detected, siteId = null, subscription, cloud = false, hostId, onSelectPort }: PublicAddressesSectionProps) {
  const { t } = useTranslation(["publicAddresses", "sites", "common"]);
  const [settingUp, setSettingUp] = useState(false);
  const { canWrite } = useTenant();
  const { canChange } = useSiteAccess();
  const queryClient = useQueryClient();
  const now = useNow();
  const [draft, setDraft] = useState<PublicAddressDraft | null>(null);
  const [removing, setRemoving] = useState<PublicAddressRow | null>(null);

  // Only a site's page is given `detected` (null without an agent).
  const sitePage = detected !== undefined;
  const loose = sitePage ? rows.filter((r) => r.listed_uplink_id === null) : [];
  const unrecorded = sitePage && detected && !detected.covered ? detected : null;

  const removal = useMutation({
    mutationFn: (id: string) => deletePublicAddress(id),
    onSuccess: () => {
      invalidatePublicAddresses(queryClient);
      setRemoving(null);
    },
  });

  const canAdd = canWrite && (!!siteId || uplinks.some((u) => u.id));
  if (!uplinks.length && !loose.length && !unrecorded && !(sitePage && canAdd)) return null;

  const lines = uplinks.filter((u) => u.id);
  const noLine = sitePage && uplinks.length === 0;
  const cloudOnly = cloud && noLine;

  const renderRows = (list: PublicAddressRow[], routed = false) =>
    list.length > 0 && (
      <ul className="flex flex-col">
        {list.map((r) => {
          // On a line, what nobody has is its router's own; a subnet belongs to whoever has its addresses.
          const free = !!r.id && !r.holder && !r.uplink_id && !r.address.includes("/");
          const note = [r.seen && t("row.seen"), r.description].filter(Boolean).join(" · ");
          return (
            <li
              key={r.id ?? r.network_id ?? r.address}
              className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-0.5 py-1 pl-6 text-[13px]"
              style={{ "--indent": `${r.depth * 18}px` } as CSSProperties}
            >
              {/* The indent is the address's own: who has it stays in one column. */}
              <span className="min-w-0 flex-1 pl-[var(--indent)] sm:min-w-[11.5rem] sm:max-w-full sm:flex-none">
                <CopyableValue value={r.address} kind={t("sites:copyKinds.publicAddress")} className="font-mono tabular-nums" wrap />
              </span>
              {/* On a phone: a line of its own, under the address, after the actions. */}
              {(r.holder || r.network_id || free || r.private || note) && (
                <span className="order-last flex min-w-0 basis-full flex-wrap items-center gap-x-3 gap-y-0.5 pl-[var(--indent)] sm:order-none sm:flex-1 sm:basis-0 sm:pl-0">
                  {r.holder && (
                    <Link to={holderHref(r.holder)} className="min-w-0 break-words font-mono text-xs hover:text-link">
                      {holderName(r.holder)}
                    </Link>
                  )}
                  {r.holder?.kind === "vip" && <Chip uppercase tone="vip">{t("row.vip")}</Chip>}
                  {r.network_id && (
                    <Link to={`/networks/${r.network_id}`} className="inline-flex items-center gap-1 text-xs text-default-500 hover:text-link">
                      {t("row.network", { count: r.network_used ?? 0 })}
                      <ChevronRight size={12} aria-hidden />
                    </Link>
                  )}
                  {free && <span className="text-xs text-default-400">{t(routed ? "row.router" : "row.unassigned")}</span>}
                  {r.private && <Chip uppercase tone="muted">{t("row.private")}</Chip>}
                  {note && <span className="min-w-0 break-words text-xs text-default-400">{note}</span>}
                </span>
              )}
              {r.id && canChange(r.id) && (
                <span className="ml-auto flex shrink-0 gap-0.5">
                  <Button isIconOnly variant="ghost" size="sm" className={iconButton} aria-label={t("row.edit", { address: r.address })} onPress={() => setDraft({ row: r })}>
                    <Pencil size={13} aria-hidden />
                  </Button>
                  <Button isIconOnly variant="ghost" size="sm" className={iconButton} aria-label={t("row.delete", { address: r.address })} onPress={() => setRemoving(r)}>
                    <Trash2 size={13} aria-hidden />
                  </Button>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    );

  const lineHead = (u: SiteUplink, empty: boolean) => {
    const Icon = uplinkDashed(u) ? RadioTower : Globe;
    const speed = uplinkSpeed(u);
    const sharers = u.shared_with;
    const where = "ml-auto inline-flex min-h-6 items-center gap-1 font-mono text-xs text-default-500";
    const to = (children: ReactNode, href: string) => (
      <Link to={href} className={`${where} hover:text-link`}>
        {children}
        <ChevronRight size={12} aria-hidden />
      </Link>
    );
    const port =
      u.port_number === null ? "" : portTag({ number: u.port_number, label: u.port_label, printed_number: u.printed_number, number_prefix: u.number_prefix, media: u.port_media, unnumbered_index: u.unnumbered_index }, "WAN ");
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
        <Icon size={14} className="shrink-0 text-default-400" aria-hidden />
        <h3 className="font-medium">{uplinkKind(u)}</h3>
        <Chip uppercase tone={u.role === "failover" ? "muted" : "neutral"} dashed={u.role === "failover"}>
          {uplinkRole(u)}
        </Chip>
        {u.carrier && <span className="text-default-500">{u.carrier}</span>}
        {speed && <span className="font-mono text-xs text-default-500 tabular-nums">{speed}</span>}
        <PathInline path={u.path} />
        {empty && (
          <span className="text-xs text-default-400">
            {/* A line from before #610 (an offline copy) has its address and no rows. */}
            {u.public_addresses.length ? <span className="font-mono">{u.public_addresses.join(", ")}</span> : t("line.none")}
            {u.id && canChange(u.id) && (
              <>
                {" · "}
                <button type="button" className="min-h-10 text-link hover:underline sm:min-h-6" onClick={() => setDraft({ uplinkId: u.id })}>
                  {t("line.add")}
                </button>
              </>
            )}
          </span>
        )}
        {sharers.length > 0 && (
          <span className="text-xs text-default-500">
            {t("sites:uplinks.sharedWith", { hosts: new Intl.ListFormat(locale(), { type: "conjunction" }).format(sharers.map((a) => a.name)) })}
          </span>
        )}
        {u.host_id ? (
          u.host_id === hostId ? (
            <span className={where}>{u.interface_label}</span>
          ) : (
            to(`${u.hostname} · ${u.interface_label}`, `/hosts/${u.host_id}`)
          )
        ) : onSelectPort && u.port_id ? (
          <button type="button" onClick={() => onSelectPort(u.port_id!)} className={`${where} hover:text-link`}>
            {port}
          </button>
        ) : (
          to(`${u.appliance_name} · ${port}`, `/appliances/${u.appliance_id}`)
        )}
      </div>
    );
  };

  const count = rows.length;
  const age = unrecorded?.at ? shortAgo(unrecorded.at, now) : null;

  return (
    <Section
      title={sitePage ? t("internet.title") : t("title")}
      className="mb-[18px]"
      right={
        <span className="flex items-center gap-3">
          {count > 0 && <span className="tabular-nums">{count}</span>}
          {canAdd && (
            <Button variant="outline" size="sm" className="min-h-10 sm:min-h-8" onPress={() => setDraft({})}>
              <Plus size={14} aria-hidden />
              {t("common:actions.add")}
            </Button>
          )}
        </span>
      }
    >
      <div id="public-addresses" className="flex scroll-mt-24 flex-col divide-y divide-foreground/[0.06]">
        {cloudOnly && unrecorded && (
          <div className="flex flex-col items-start gap-2 py-2 text-[13px] first:pt-0">
            <p>
              <Trans
                t={t}
                i18nKey="internet.cloudQuestion"
                values={{ ip: unrecorded.address }}
                components={{ ip: <span className="font-mono tabular-nums" /> }}
              />
            </p>
            {canWrite && siteId && (
              <Button variant="primary" size="sm" className="min-h-10 sm:min-h-8" onPress={() => setDraft({ address: unrecorded.address })}>
                {t("internet.cloudPick")}
              </Button>
            )}
          </div>
        )}
        {cloudOnly && !unrecorded && !loose.length && <p className="text-[13px] text-default-400">{t("internet.cloudEmpty")}</p>}
        {noLine && !cloud && (
          <div className="py-2 first:pt-0">
            <div className="flex flex-col gap-2 text-[13px]">
              <p className="text-default-500">{t("internet.noLine")}</p>
              {unrecorded && (
                <p>
                  <Trans
                    t={t}
                    i18nKey="internet.question"
                    values={{ ip: unrecorded.address }}
                    components={{ ip: <span className="font-mono tabular-nums" /> }}
                  />
                </p>
              )}
              {canWrite && siteId && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="primary" size="sm" className="min-h-10 sm:min-h-8" onPress={() => setSettingUp(true)}>
                    {t("setUp.title")}
                  </Button>
                  <Button variant="ghost" size="sm" className="min-h-10 sm:min-h-8" onPress={() => setDraft({ address: unrecorded?.address })}>
                    {t("internet.recordOnly")}
                  </Button>
                </div>
              )}
            </div>
          </div>
        )}
        {uplinks.map((u) => {
          const own = rows.filter((r) => u.id && r.listed_uplink_id === u.id);
          return (
            <div key={u.port_id ?? u.interface_id} className="py-2 first:pt-0">
              {lineHead(u, own.length === 0)}
              {renderRows(own, !!u.appliance_id)}
            </div>
          );
        })}
        {loose.length > 0 && (
          <div className="py-2 first:pt-0">
            {sitePage && !cloudOnly && <h3 className="text-[13px] font-medium text-default-500">{t("line.noLine")}</h3>}
            {renderRows(loose)}
          </div>
        )}
        {!noLine && !uplinks.length && !loose.length && !unrecorded && <p className="text-[13px] text-default-400">{t("empty")}</p>}
        {!noLine && unrecorded && (
          <div className="py-2 first:pt-0">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-dashed border-foreground/20 px-3 py-2 text-[13px]">
              <CopyableValue value={unrecorded.address} kind={t("sites:copyKinds.publicAddress")} className="font-mono tabular-nums" wrap />
              <span className="min-w-0 text-xs text-default-500">
                {age ? t("detected.age", { ago: age === t("common:time.justNow") ? age : t("common:time.ago", { age }) }) : t("detected.plain")}
              </span>
              {canWrite && (
                <span className="ml-auto flex flex-wrap justify-end gap-2">
                  {(lines.length ? lines : [null]).map((u) => (
                    <Button
                      key={u?.id ?? "site"}
                      variant="outline"
                      size="sm"
                      className="min-h-10 sm:min-h-8"
                      onPress={() => setDraft({ address: unrecorded.address, uplinkId: u?.id })}
                    >
                      {u ? t("detected.addTo", { line: uplinkName(u) }) : t("detected.record")}
                    </Button>
                  ))}
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      {settingUp && siteId && (
        <SetUpLineDialog siteId={siteId} seen={unrecorded?.address ?? null} subscription={subscription} onClose={() => setSettingUp(false)} />
      )}
      {draft && <PublicAddressDialog draft={draft} siteId={siteId} lines={uplinks} onClose={() => setDraft(null)} />}
      <ConfirmDialog
        isOpen={!!removing}
        onClose={() => setRemoving(null)}
        onConfirm={() => removing?.id && removal.mutate(removing.id)}
        isLoading={removal.isPending}
        variant="danger"
        title={t("delete.title")}
        description={removing ? deleteText(removing) : ""}
        confirmLabel={t("common:actions.delete")}
      />
    </Section>
  );

  function deleteText(row: PublicAddressRow) {
    const line = uplinks.find((u) => u.id === row.uplink_id);
    const inside = rows.some((r) => r !== row && r.address !== row.address && addressContains(row.address, r.address));
    const main = row.holder
      ? t(row.holder.ip === row.address ? "delete.own" : "delete.holder", { name: holderName(row.holder) })
      : line
        ? t("delete.line", { line: line.carrier ?? uplinkKind(line) })
        : t("delete.nobody");
    return inside ? `${main} ${t("delete.inside")}` : main;
  }
}
