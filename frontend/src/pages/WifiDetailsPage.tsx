import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Spinner } from "@heroui/react";
import { QRCodeSVG } from "qrcode.react";
import { Eye, EyeOff, LaptopMinimal, MapPin, Network as NetworkIcon, Pencil, Printer, QrCode, RefreshCw, Router, Trash2, Wifi as WifiIcon } from "lucide-react";

import { ApiError } from "@/api/client";
import type { Wifi, WifiOverview } from "@/api/schemas";
import { deleteWifi, getWifi, getWifiOverview, wifiOverviewKey } from "@/api/endpoints/wifis";
import { useTenant } from "@/auth/TenantContext";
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
import { buildWifiQrPayload, plural } from "@/lib/utils";
import { bandNumber, parseBands } from "@/lib/wifi";
import { detailTitle, eyebrow, section, Section } from "@/components/common/Section";
import { BackLink } from "@/components/common/BackLink";
import { Chip } from "@/components/common/Chip";
import { Timestamps } from "@/components/common/Timestamps";
import { usePageTitle } from "@/lib/pageTitle";

/** A missing, foreign (404) or malformed (422) id: nothing to show. */
const isNotFound = (err: unknown) => err instanceof ApiError && (err.status === 404 || err.status === 422);
const retryUnlessNotFound = (count: number, err: unknown) => !isNotFound(err) && count < 1;

const eyebrowRow = `flex items-center gap-1.5 ${eyebrow}`;
const tile = `min-w-0 px-[18px] py-4 ${section}`;

/** How to join: the QR, the password (masked until asked), the join sheet
 *  and the poster to print (#314). */
function JoinTile({ wifi, onJoin, onPrint }: { wifi: Wifi; onJoin: () => void; onPrint: () => void }) {
  const [revealed, setRevealed] = useState(false);
  const bands = parseBands(wifi.band).map((b) => `${bandNumber(b)} GHz`).join(" / ");
  return (
    <div className={tile}>
      <p className={eyebrowRow}>
        <QrCode size={12} aria-hidden /> How to join
      </p>
      <div className="mt-3 flex gap-4">
        <button
          type="button"
          onClick={onJoin}
          aria-label={`Show ${wifi.ssid} to join`}
          className="w-[96px] shrink-0 self-start rounded-2xl bg-white p-2 sm:w-[120px] sm:p-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <QRCodeSVG
            value={buildWifiQrPayload({ ssid: wifi.ssid, security: wifi.security, password: wifi.password })}
            size={240}
            marginSize={0}
            className="h-auto w-full"
          />
        </button>
        <div className="flex min-w-0 flex-1 flex-col gap-2.5">
          <p className={eyebrowRow}>Password</p>
          {wifi.password ? (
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
                aria-label={revealed ? "Hide password" : "Reveal password"}
                onPress={() => setRevealed((r) => !r)}
              >
                {revealed ? <EyeOff size={14} /> : <Eye size={14} />}
              </Button>
            </div>
          ) : (
            <p className="text-sm text-default-400">None — it is an open network</p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="primary" startContent={<QrCode size={13} />} onPress={onJoin}>
              Show to join
            </Button>
            <Button size="sm" variant="outline" startContent={<Printer size={13} />} onPress={onPrint}>
              Print
            </Button>
          </div>
          <p className="text-xs text-default-400">
            {wifi.security || "open"}
            {bands ? ` · ${bands}` : ""}
          </p>
        </div>
      </div>
    </div>
  );
}

/** One site it reaches, and why: through which APs, through which network. */
function ReachTile({ site, overview }: { site: WifiOverview["sites"][number]; overview: WifiOverview }) {
  const aps = overview.aps.filter((a) => site.via_ap_ids.includes(a.id));
  const nets = overview.networks.filter((n) => site.via_network_ids.includes(n.id));
  return (
    <div className={tile}>
      <p className={eyebrowRow}>
        <MapPin size={12} aria-hidden /> Reaches
      </p>
      <Link to={`/sites/${site.site_id}`} className="mt-2 block truncate text-lg font-semibold hover:underline underline-offset-2">
        {site.name}
      </Link>
      <div className="mt-2 grid grid-cols-[14px_minmax(0,1fr)] items-start gap-x-2 gap-y-1.5 text-[13px]">
        <Router size={14} className={aps.length ? "mt-0.5 text-appliance" : "mt-0.5 text-default-400"} aria-hidden />
        {aps.length ? (
          <span className="text-default-500">
            via <span className="font-mono text-foreground">{aps.map((a) => a.name).join(", ")}</span>
          </span>
        ) : (
          <span className="text-default-400">no AP recorded broadcasting it</span>
        )}
        {nets.length ? (
          nets.map((n) => (
            <span key={n.id} className="contents">
              <NetworkIcon size={14} className="mt-0.5 text-default-400" aria-hidden />
              <span className="min-w-0 text-default-500">
                via{" "}
                <Link to={`/networks/${n.id}`} className="font-mono text-link hover:underline">
                  {n.subnet}
                </Link>
                {n.description ? ` ${n.description}` : ""}
              </span>
            </span>
          ))
        ) : (
          <>
            <NetworkIcon size={14} className="mt-0.5 text-default-400" aria-hidden />
            <span className="text-default-400">no network mapped</span>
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
  const { canWrite } = useTenant();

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
  const [editing, setEditing] = useState<Wifi | null>(null);
  const [joining, setJoining] = useState<Wifi | null>(null);
  const [printing, setPrinting] = useState<Wifi | null>(null);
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

  const wifi = wifiQuery.data;
  const overview = overviewQuery.data;
  const notFound = wifiQuery.isError && isNotFound(wifiQuery.error);

  usePageTitle(wifi?.ssid, "Wi-Fi");
  if (wifiQuery.isLoading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner color="accent" size="lg" />
      </div>
    );
  }
  if (notFound || (!wifi && !wifiQuery.isError)) {
    return (
      <NotFound icon={<WifiIcon size={24} />} what="Wi-Fi" back={{ to: "/wifis", label: "Wi-Fi" }} />
    );
  }
  if (!wifi) {
    return (
      <EmptyState
        icon={<WifiIcon size={24} />}
        title="Couldn't load this Wi-Fi"
        description={(wifiQuery.error as Error).message}
        action={{ label: "Retry", icon: <RefreshCw size={14} />, onClick: () => wifiQuery.refetch() }}
      />
    );
  }

  const siteName = new Map(overview?.sites.map((s) => [s.site_id, s.name]) ?? []);
  const reachCols = Math.max(overview?.sites.length ?? 1, 1);

  return (
    <div className="animate-fade-in pb-12">
      <BackLink to="/wifis" label="Wi-Fi" className="mb-4" />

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
                  <MapPin size={10} aria-hidden /> {plural(overview.sites.length, "site")}
                </Chip>
              </>
            )}
          </div>
          {wifi.description && <p className="mt-2 text-sm text-default-500">{wifi.description}</p>}
        </div>
        <div className="flex gap-2 max-sm:w-full">
          <ReadOnlyTooltip show={!canWrite}>
            <Button variant="outline" size="sm" startContent={<Pencil size={13} />} isDisabled={!canWrite} onPress={() => setEditing(wifi)}>
              Edit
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
              Delete
            </Button>
          </ReadOnlyTooltip>
        </div>
      </header>

      <div className="@container mb-[18px]">
        <div
          className="grid grid-cols-1 gap-[18px] @3xl:[grid-template-columns:var(--cols)]"
          style={{ "--cols": `minmax(0,1.45fr) repeat(${reachCols}, minmax(0,1fr))` } as React.CSSProperties}
        >
          <JoinTile wifi={wifi} onJoin={() => setJoining(wifi)} onPrint={() => setPrinting(wifi)} />
          {overview &&
            (overview.sites.length ? (
              overview.sites.map((s) => <ReachTile key={s.site_id} site={s} overview={overview} />)
            ) : (
              <div className={tile}>
                <p className={eyebrowRow}>
                  <MapPin size={12} aria-hidden /> Reaches
                </p>
                <p className="mt-2 text-lg font-semibold">No site</p>
                <p className="mt-2 text-[13px] text-default-400">No AP broadcasts it and no network is mapped to it.</p>
              </div>
            ))}
        </div>
      </div>

      {overviewQuery.isError && !isNotFound(overviewQuery.error) && (
        <RetryNote error={overviewQuery.error} onRetry={() => void overviewQuery.refetch()}>
          Couldn&apos;t load where this Wi-Fi reaches
        </RetryNote>
      )}

      {overview && (
        <Section
          title="Networks it feeds"
          className="@container mb-[18px]"
          right={
            <span className="flex items-center gap-3">
              <OpenInLink to="/networks">Open in Networks</OpenInLink>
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
                    {n.vlan != null && <span className="ml-2 font-normal text-default-400">VLAN {n.vlan}</span>}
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
              No network is mapped to {wifi.ssid}. Map its subnet in Networks › Edit › Wi-Fi.
            </p>
          )}
        </Section>
      )}

      {overview && (
        <Section
          title="Broadcast by"
          className="@container mb-[18px]"
          right={
            <span className="flex items-center gap-3">
              <OpenInLink to="/appliances">Open in Appliances</OpenInLink>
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
                    access point{a.model ? ` · ${a.model}` : ""}
                    {a.management_ip && (
                      <>
                        {" "}· mgmt <span className="font-mono">{a.management_ip}</span>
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
              No access point is recorded broadcasting {wifi.ssid}. Tick it on the AP in Appliances.
            </p>
          )}
        </Section>
      )}

      {overview && (
        <Section
          title="Clients"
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
                    {c.ap_id ? (
                      <>
                        pinned to{" "}
                        <Link to={`/appliances/${c.ap_id}`} className="font-mono hover:text-link">
                          {c.ap_name}
                        </Link>
                      </>
                    ) : (
                      "any AP"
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
              No client recorded. Connect a host&apos;s interface on one of its networks from the host page.
            </p>
          )}
        </Section>
      )}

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
        title={<>Delete <span className="font-mono">{wifi.ssid}</span>?</>}
        description={
          <>
            Networks mapped to it keep their addresses but lose the link, and the APs that broadcast it stop listing it.
            This action cannot be undone.
          </>
        }
        confirmLabel="Delete Wi-Fi"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMutation.isPending}
      />
    </div>
  );
}
