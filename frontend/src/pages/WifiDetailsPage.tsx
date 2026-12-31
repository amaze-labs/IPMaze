import { useEffect, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Spinner } from "@heroui/react";
import { QRCodeSVG } from "qrcode.react";
import { Eye, EyeOff, KeyRound, LaptopMinimal, MapPin, Network as NetworkIcon, Pencil, Printer, QrCode, RefreshCw, Router, Trash2, TriangleAlert, Wifi as WifiIcon } from "lucide-react";

import { SubnetPlace } from "@/components/common/SubnetPlace";
import { ApiError } from "@/api/client";
import type { WifiOverview } from "@/api/schemas";
import { useOpenWifi, type OpenWifi } from "@/auth/WifiVaultContext";
import { WifiVaultBar } from "@/components/wifis/WifiVaultBar";
import { deleteWifi, getWifi, getWifiOverview, wifiOverviewKey } from "@/api/endpoints/wifis";
import { useCanChange } from "@/auth/siteAccess";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { CopyableValue } from "@/components/common/CopyableValue";
import { EmptyState } from "@/components/common/EmptyState";
import { NotFound } from "@/components/common/NotFound";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { OpenInLink, RetryNote } from "@/components/sites/detail/parts";
import { Button } from "@/components/ui/Button";
import { WifiFormModal } from "@/components/wifis/WifiFormModal";
import { WifiJoinSheet } from "@/components/wifis/WifiJoinSheet";
import { WifiPrintModal } from "@/components/wifis/WifiPrintModal";
import { BandChips, PASSWORD_MASK, PasswordText, SecurityChip } from "@/components/wifis/parts";
import { buildWifiQrPayload } from "@/lib/utils";
import { bandNumber, canJoinByQr, parseBands, passwordMissing } from "@/lib/wifi";
import { detailTitle, eyebrow, section, Section } from "@/components/common/Section";
import { BackLink } from "@/components/common/BackLink";
import { Chip } from "@/components/common/Chip";
import { Timestamps } from "@/components/common/Timestamps";
import { MentionsSection } from "@/components/pages/MentionsSection";
import { usePageTitle } from "@/lib/pageTitle";

/** A missing, foreign (404) or malformed (422) id: nothing to show. */
const isNotFound = (err: unknown) => err instanceof ApiError && (err.status === 404 || err.status === 422);
const retryUnlessNotFound = (count: number, err: unknown) => !isNotFound(err) && count < 1;

const eyebrowRow = `flex items-center gap-1.5 ${eyebrow}`;
const tile = `min-w-0 px-[18px] py-4 ${section}`;

/** How to join: the QR, the password (masked until asked), the join sheet
 *  and the poster to print (#314). */
function JoinTile({ wifi, canWrite, onJoin, onPrint, onEdit }: { wifi: OpenWifi; canWrite: boolean; onJoin: () => void; onPrint: () => void; onEdit: () => void }) {
  const { t } = useTranslation(["wifis", "common"]);
  const [revealed, setRevealed] = useState(false);
  const bands = parseBands(wifi.band).map((b) => `${bandNumber(b)} GHz`).join(" / ");
  const facts = (
    <p className="text-xs text-default-400">
      {wifi.security || t("security.openChip")}
      {bands ? ` · ${bands}` : ""}
    </p>
  );
  if (!canJoinByQr(wifi.security)) {
    // 802.1X (#518): each person signs in with their own account, so
    // there is no shared password, no QR and no poster.
    return (
      <div className={tile}>
        <p className={eyebrowRow}>
          <KeyRound size={12} aria-hidden /> {t("detail.howToJoin")}
        </p>
        <div className="mt-3 flex flex-col gap-2.5">
          <p className="text-sm text-default-600">{t("enterprise.howToJoin")}</p>
          {facts}
        </div>
      </div>
    );
  }
  if (wifi.hidden) {
    // Not in this access (#742): nothing to join with, and who can give it.
    return (
      <div className={tile}>
        <p className={eyebrowRow}>
          <KeyRound size={12} aria-hidden /> {t("detail.howToJoin")}
        </p>
        <div className="mt-3 flex flex-col items-start gap-3">
          <p className="flex w-full gap-2.5 rounded-xl border border-foreground/10 bg-foreground/[0.03] px-3.5 py-3 text-sm leading-relaxed text-default-600">
            <EyeOff size={16} className="mt-[3px] shrink-0 text-default-400" aria-hidden />
            <span>{t("detail.passwordHidden")}</span>
          </p>
          {facts}
        </div>
      </div>
    );
  }
  if (passwordMissing(wifi)) {
    // Not recorded here (#706): nothing to join with, so say why.
    return (
      <div className={tile}>
        <p className={eyebrowRow}>
          <KeyRound size={12} aria-hidden /> {t("detail.howToJoin")}
        </p>
        <div className="mt-3 flex flex-col items-start gap-3">
          <p className="flex w-full gap-2.5 rounded-xl border border-warning/30 bg-warning/10 px-3.5 py-3 text-sm leading-relaxed text-default-700">
            <TriangleAlert size={16} className="mt-[3px] shrink-0 text-warning" aria-hidden />
            <span>{t("detail.passwordMissing")}</span>
          </p>
          {facts}
          <ReadOnlyTooltip show={!canWrite}>
            <Button variant="outline" size="sm" startContent={<Pencil size={13} />} isDisabled={!canWrite} onPress={onEdit}>
              {t("detail.addPassword")}
            </Button>
          </ReadOnlyTooltip>
        </div>
      </div>
    );
  }
  return (
    <div className={tile}>
      <p className={eyebrowRow}>
        <QrCode size={12} aria-hidden /> {t("detail.howToJoin")}
      </p>
      <div className="mt-3 flex gap-4">
        <button
          type="button"
          onClick={onJoin}
          aria-label={t("detail.showSsid", { ssid: wifi.ssid })}
          className="w-[96px] shrink-0 self-start overflow-hidden rounded-2xl bg-white p-2 sm:w-[120px] sm:p-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          {/* Locked (#351): blurred, and it holds no password anyway. */}
          <QRCodeSVG
            value={buildWifiQrPayload({ ssid: wifi.ssid, security: wifi.security, password: wifi.password })}
            size={240}
            marginSize={0}
            className={wifi.sealed ? "h-auto w-full blur-sm" : "h-auto w-full"}
          />
        </button>
        <div className="flex min-w-0 flex-1 flex-col gap-2.5">
          <p className={eyebrowRow}>{t("join.password")}</p>
          {wifi.sealed ? (
            <p className="text-sm text-default-400">
              <span className="font-mono tracking-[0.08em]">{PASSWORD_MASK}</span>
              <span className="block text-xs">{t("vault.unlockToSee")}</span>
            </p>
          ) : wifi.password ? (
            <div className="flex min-w-0 items-center gap-1.5">
              {/* The password copies itself, masked or not, glyph after it (#205). */}
              <span className="min-w-0 flex-1">
                <CopyableValue
                  value={wifi.password}
                  kind="password"
                  secret
                  glyphSize={13}
                  className="font-mono text-base tracking-[0.02em] hover:text-foreground sm:tracking-[0.08em]"
                >
                  {revealed ? <PasswordText password={wifi.password} /> : PASSWORD_MASK}
                </CopyableValue>
              </span>
              <Button
                size="sm"
                variant="outline"
                isIconOnly
                aria-label={revealed ? t("form.hidePassword") : t("detail.revealPassword")}
                onPress={() => setRevealed((r) => !r)}
              >
                {revealed ? <EyeOff size={14} /> : <Eye size={14} />}
              </Button>
            </div>
          ) : (
            <p className="text-sm text-default-400">{t("join.noPassword")}</p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="primary" startContent={<QrCode size={13} />} onPress={onJoin}>
              {t("card.showToJoin")}
            </Button>
            <Button size="sm" variant="outline" startContent={<Printer size={13} />} onPress={onPrint}>
              {t("common:actions.print")}
            </Button>
          </div>
          {facts}
        </div>
      </div>
    </div>
  );
}

/** One site it reaches, and why: through which APs, through which network. */
function ReachTile({ site, overview }: { site: WifiOverview["sites"][number]; overview: WifiOverview }) {
  const aps = overview.aps.filter((a) => site.via_ap_ids.includes(a.id));
  const nets = overview.networks.filter((n) => site.via_network_ids.includes(n.id));
  const { t } = useTranslation("wifis");
  return (
    <div className={tile}>
      <p className={eyebrowRow}>
        <MapPin size={12} aria-hidden /> {t("card.reaches")}
      </p>
      <Link to={`/sites/${site.site_id}`} className="mt-2 block truncate text-lg font-semibold hover:underline underline-offset-2">
        {site.name}
      </Link>
      <div className="mt-2 grid grid-cols-[14px_minmax(0,1fr)] items-start gap-x-2 gap-y-1.5 text-[13px]">
        <Router size={14} className={aps.length ? "mt-0.5 text-appliance" : "mt-0.5 text-default-400"} aria-hidden />
        {aps.length ? (
          <span className="text-default-500">
            <Trans
              t={t}
              i18nKey="detail.via"
              values={{ what: aps.map((a) => a.name).join(", ") }}
              components={{ mono: <span className="font-mono text-foreground" /> }}
            />
          </span>
        ) : (
          <span className="text-default-400">{t("detail.noApLower")}</span>
        )}
        {nets.length ? (
          nets.map((n) => (
            <span key={n.id} className="contents">
              <NetworkIcon size={14} className="mt-0.5 text-default-400" aria-hidden />
              <span className="min-w-0 text-default-500">
                <Trans
                  t={t}
                  i18nKey="detail.via"
                  values={{ what: n.subnet }}
                  components={{ mono: <Link to={`/networks/${n.id}`} className="font-mono text-link hover:underline" /> }}
                />
                {n.description ? ` ${n.description}` : ""}
              </span>
            </span>
          ))
        ) : (
          <>
            <NetworkIcon size={14} className="mt-0.5 text-default-400" aria-hidden />
            <span className="text-default-400">{t("card.noNetwork")}</span>
          </>
        )}
      </div>
    </div>
  );
}

const row = "grid items-center gap-x-4 gap-y-0.5 border-t border-foreground/[0.06] py-2.5 text-[13px] first:border-t-0";

/**
 * `/wifis/:wifiId` — the answer-first Wi-Fi detail: header → how to join +
 * one tile per site it reaches → the networks it feeds → the APs that
 * broadcast it → footer. Reads the Wi-Fi and its overview row only.
 */
export function WifiDetailsPage() {
  const { wifiId } = useParams<{ wifiId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const canWrite = useCanChange(wifiId);
  const { t } = useTranslation(["wifis", "common"]);

  const wifiQuery = useQuery({
    queryKey: ["wifis", wifiId],
    queryFn: () => getWifi(wifiId as string),
    enabled: !!wifiId,
    retry: retryUnlessNotFound,
  });
  const overviewQuery = useQuery({
    queryKey: wifiOverviewKey(wifiId ?? ""),
    queryFn: () => getWifiOverview(wifiId as string),
    enabled: !!wifiId,
    retry: retryUnlessNotFound,
    refetchOnMount: "always",
  });

  // The editor gets a SNAPSHOT taken on Edit: a refetched object would
  // reset the form mid-edit.
  const [editing, setEditing] = useState<OpenWifi | null>(null);
  const [joining, setJoining] = useState<OpenWifi | null>(null);
  const [printing, setPrinting] = useState<OpenWifi | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => {
    setEditing(null);
    setJoining(null);
    setPrinting(null);
    setConfirmDelete(false);
  }, [wifiId]);

  const deleteMutation = useMutation({
    mutationFn: async () => deleteWifi(wifiId as string),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["wifis"] });
      queryClient.invalidateQueries({ queryKey: ["networks"] });
      queryClient.invalidateQueries({ queryKey: ["appliances"] });
      navigate("/wifis");
    },
  });

  // Decrypted when the scope is unlocked (#351), `sealed` otherwise.
  const wifi = useOpenWifi(wifiQuery.data);
  const overview = overviewQuery.data;
  const notFound = wifiQuery.isError && isNotFound(wifiQuery.error);

  usePageTitle(wifi?.ssid, t("common:entities.wifi"));
  if (wifiQuery.isLoading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner color="accent" size="lg" />
      </div>
    );
  }
  if (notFound || (!wifi && !wifiQuery.isError)) {
    return (
      <NotFound
        icon={<WifiIcon size={24} />}
        what={t("common:entities.wifi")}
        back={{ to: "/wifis", label: t("common:entities.wifi") }}
      />
    );
  }
  if (!wifi) {
    return (
      <EmptyState
        icon={<WifiIcon size={24} />}
        title={t("detail.loadError")}
        description={(wifiQuery.error as Error).message}
        action={{ label: t("common:actions.retry"), icon: <RefreshCw size={14} />, onClick: () => wifiQuery.refetch() }}
      />
    );
  }

  const siteName = new Map(overview?.sites.map((s) => [s.site_id, s.name]) ?? []);
  const reachCols = Math.max(overview?.sites.length ?? 1, 1);

  return (
    <div className="animate-fade-in pb-12">
      <BackLink to="/wifis" label={t("common:entities.wifi")} className="mb-4" />

      <header className="mb-5 flex flex-wrap items-start gap-4">
        <div className="flex h-[60px] w-[60px] shrink-0 items-center justify-center rounded-2xl border border-foreground/[0.08] bg-content1 text-link">
          <WifiIcon size={26} aria-hidden />
        </div>
        <div className="min-w-0 flex-1">
          <h1 className={`break-all leading-tight ${detailTitle}`}>{wifi.ssid}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <SecurityChip security={wifi.security} />
            <BandChips band={wifi.band} />
            {overview && (
              <>
                <Chip mono tone="muted">
                  <MapPin size={10} aria-hidden /> {t("common:counts.sites", { count: overview.sites.length })}
                </Chip>
              </>
            )}
          </div>
          {wifi.description && <p className="mt-2 text-sm text-default-500">{wifi.description}</p>}
        </div>
        <div className="flex flex-wrap gap-2 max-sm:w-full">
          <WifiVaultBar />
          <ReadOnlyTooltip show={!canWrite}>
            <Button variant="outline" size="sm" startContent={<Pencil size={13} />} isDisabled={!canWrite} onPress={() => setEditing(wifi)}>
              {t("common:actions.edit")}
            </Button>
          </ReadOnlyTooltip>
          <ReadOnlyTooltip show={!canWrite}>
            <Button
              variant="danger-soft"
              size="sm"
              startContent={<Trash2 size={13} />}
              isDisabled={!canWrite}
              isLoading={deleteMutation.isPending}
              onPress={() => setConfirmDelete(true)}
            >
              {t("common:actions.delete")}
            </Button>
          </ReadOnlyTooltip>
        </div>
      </header>

      <div className="@container mb-[18px]">
        <div
          className="grid grid-cols-1 gap-[18px] @3xl:[grid-template-columns:var(--cols)]"
          style={{ "--cols": `minmax(0,1.45fr) repeat(${reachCols}, minmax(0,1fr))` } as React.CSSProperties}
        >
          <JoinTile wifi={wifi} canWrite={canWrite} onJoin={() => setJoining(wifi)} onPrint={() => setPrinting(wifi)} onEdit={() => setEditing(wifi)} />
          {overview &&
            (overview.sites.length ? (
              overview.sites.map((s) => <ReachTile key={s.site_id} site={s} overview={overview} />)
            ) : (
              <div className={tile}>
                <p className={eyebrowRow}>
                  <MapPin size={12} aria-hidden /> {t("card.reaches")}
                </p>
                <p className="mt-2 text-lg font-semibold">{t("detail.noSite")}</p>
                <p className="mt-2 text-[13px] text-default-400">{t("detail.noSiteBody")}</p>
              </div>
            ))}
        </div>
      </div>

      {overviewQuery.isError && !isNotFound(overviewQuery.error) && (
        <RetryNote error={overviewQuery.error} onRetry={() => void overviewQuery.refetch()}>
          {t("detail.overviewError")}
        </RetryNote>
      )}

      {overview && (
        <Section
          title={t("detail.networks")}
          className="@container mb-[18px]"
          right={
            <span className="flex items-center gap-3">
              <OpenInLink to="/networks">{t("detail.openNetworks")}</OpenInLink>
              <span className="font-mono tabular-nums">{overview.networks.length}</span>
            </span>
          }
        >
          {overview.networks.length ? (
            <div>
              {overview.networks.map((n) => (
                <div key={n.id} className={`${row} grid-cols-[minmax(0,1fr)_auto] @xl:grid-cols-[180px_minmax(0,1fr)_160px]`}>
                  <Link to={`/networks/${n.id}`} className="font-mono font-medium text-foreground hover:text-link">
                    {n.subnet}
                    <SubnetPlace id={n.id} siteShown />
                    {n.vlan != null && <span className="ml-2 font-normal text-default-400">{t("detail.vlan", { vlan: n.vlan })}</span>}
                  </Link>
                  <span className="truncate text-default-500 @max-xl:hidden">{n.description ?? "—"}</span>
                  <span className="inline-flex items-center gap-1.5 truncate text-default-500">
                    <MapPin size={12} className="text-default-400" aria-hidden />
                    {siteName.get(n.site_id) ?? "—"}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-[13px] text-default-400">
              {t("detail.noNetworks", { ssid: wifi.ssid })}
            </p>
          )}
        </Section>
      )}

      {overview && (
        <Section
          title={t("detail.broadcastBy")}
          className="@container mb-[18px]"
          right={
            <span className="flex items-center gap-3">
              <OpenInLink to="/appliances">{t("detail.openAppliances")}</OpenInLink>
              <span className="font-mono tabular-nums">{overview.aps.length}</span>
            </span>
          }
        >
          {overview.aps.length ? (
            <div>
              {overview.aps.map((a) => (
                <div key={a.id} className={`${row} grid-cols-[minmax(0,1fr)_auto] @xl:grid-cols-[180px_minmax(0,1fr)_160px]`}>
                  <span className="inline-flex min-w-0 items-center gap-2">
                    <Router size={14} className="shrink-0 text-appliance" aria-hidden />
                    <Link to={`/appliances/${a.id}`} className="truncate font-mono hover:text-link">
                      {a.name}
                    </Link>
                  </span>
                  <span className="truncate text-default-500 @max-xl:hidden">
                    {t("detail.accessPoint")}
                    {a.model ? ` · ${a.model}` : ""}
                    {a.management_ip && (
                      <>
                        {" "}
                        <Trans
                          t={t}
                          i18nKey="detail.mgmt"
                          values={{ ip: a.management_ip }}
                          components={{ mono: <span className="font-mono" /> }}
                        />
                      </>
                    )}
                  </span>
                  <span className="inline-flex items-center gap-1.5 truncate text-default-500">
                    <MapPin size={12} className="text-default-400" aria-hidden />
                    {siteName.get(a.site_id) ?? "—"}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-[13px] text-default-400">
              {t("detail.noAps", { ssid: wifi.ssid })}
            </p>
          )}
        </Section>
      )}

      {overview && (
        <Section
          title={t("detail.clients")}
          className="@container mb-[18px]"
          right={<span className="font-mono tabular-nums">{overview.clients.length}</span>}
        >
          {overview.clients.length ? (
            <div>
              {overview.clients.map((c) => (
                <div key={c.interface_id} className={`${row} grid-cols-[minmax(0,1fr)_auto] @xl:grid-cols-[180px_minmax(0,1fr)_160px]`}>
                  <span className="inline-flex min-w-0 items-center gap-2">
                    <LaptopMinimal size={14} className="shrink-0 text-default-400" aria-hidden />
                    <Link to={`/hosts/${c.host_id}`} className="truncate font-mono hover:text-link">
                      {c.hostname}
                    </Link>
                  </span>
                  <span className="truncate text-default-500 @max-xl:hidden">
                    <span className="font-mono">{c.interface}</span> ·{" "}
                    {c.aps.length ? (
                      <>
                        {t("detail.viaAps")}{" "}
                        {c.aps.map((a, k) => (
                          <span key={a.id}>
                            {k > 0 && ", "}
                            <Link to={`/appliances/${a.id}`} className="font-mono hover:text-link">
                              {a.name}
                            </Link>
                          </span>
                        ))}
                      </>
                    ) : (
                      t("detail.anyAp")
                    )}
                  </span>
                  <span className="truncate font-mono text-default-500">
                    {c.ip ?? (c.addressing === "dhcp" ? "DHCP" : "—")}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-[13px] text-default-400">
              {t("detail.noClients")}
            </p>
          )}
        </Section>
      )}

      <MentionsSection link={{ kind: "wifi", id: wifi.id }} />

      <Timestamps id={wifi.id} created={wifi.created_at} updated={wifi.updated_at} className="px-1" />

      <WifiJoinSheet wifi={joining} onClose={() => setJoining(null)} />
      {/* The site only when it reaches exactly one: anything else would be a guess. */}
      <WifiPrintModal wifi={printing} site={overview?.sites.length === 1 ? overview.sites[0].name : null} onClose={() => setPrinting(null)} />
      <WifiFormModal
        isOpen={editing !== null}
        onClose={() => setEditing(null)}
        wifi={editing}
      />
      <ConfirmDialog
        isOpen={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => deleteMutation.mutate()}
        title={
          <Trans t={t} i18nKey="detail.delete.title" values={{ ssid: wifi.ssid }} components={{ mono: <span className="font-mono" /> }} />
        }
        description={t("detail.delete.body")}
        confirmLabel={t("detail.delete.ok")}
        cancelLabel={t("common:actions.cancel")}
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMutation.isPending}
      />
    </div>
  );
}
