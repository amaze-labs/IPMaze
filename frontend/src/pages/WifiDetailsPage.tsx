import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Spinner } from "@heroui/react";
import { QRCodeSVG } from "qrcode.react";
import { format, formatDistanceToNow } from "date-fns";
import {
  ArrowLeft,
  Check,
  Copy,
  Eye,
  EyeOff,
  MapPin,
  Network as NetworkIcon,
  Pencil,
  QrCode,
  RefreshCw,
  Router,
  Trash2,
  Users,
  Wifi as WifiIcon,
} from "lucide-react";

import { ApiError } from "@/api/client";
import type { Wifi, WifiOverview } from "@/api/schemas";
import { deleteWifi, getWifi, getWifiOverview, wifiOverviewKey } from "@/api/endpoints/wifis";
import { useTenant } from "@/auth/TenantContext";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { EmptyState } from "@/components/common/EmptyState";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { UuidChip } from "@/components/common/UuidChip";
import { OpenInLink, RetryNote, SiteSection } from "@/components/sites/detail/parts";
import { Button } from "@/components/ui/Button";
import { WifiFormModal } from "@/components/wifis/WifiFormModal";
import { WifiJoinSheet } from "@/components/wifis/WifiJoinSheet";
import { BandChips, PASSWORD_MASK, PasswordText, SecurityChip } from "@/components/wifis/parts";
import { buildWifiQrPayload, copyToClipboard, plural } from "@/lib/utils";
import { bandNumber, parseBands } from "@/lib/wifi";

/** A missing, foreign (404) or malformed (422) id: nothing to show. */
const isNotFound = (err: unknown) => err instanceof ApiError && (err.status === 404 || err.status === 422);
const retryUnlessNotFound = (count: number, err: unknown) => !isNotFound(err) && count < 1;

const eyebrow = "flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-[0.18em] text-default-400";
const tile = "min-w-0 rounded-3xl border border-foreground/[0.06] bg-content1/60 p-4 sm:p-5";

function When({ label, iso }: { label: string; iso: string }) {
  const d = new Date(iso);
  return (
    <span>
      {label}{" "}
      <span className="text-default-500" title={format(d, "PPpp")}>
        {formatDistanceToNow(d, { addSuffix: true })}
      </span>
    </span>
  );
}

/** How to join: the QR, the password (masked until asked) and the join sheet. */
function JoinTile({ wifi, onJoin }: { wifi: Wifi; onJoin: () => void }) {
  const [revealed, setRevealed] = useState(false);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (wifi.password && (await copyToClipboard(wifi.password))) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }
  };
  const bands = parseBands(wifi.band).map((b) => `${bandNumber(b)} GHz`).join(" / ");
  return (
    <div className={tile}>
      <p className={eyebrow}>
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
          <p className={eyebrow}>Password</p>
          {wifi.password ? (
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="min-w-0 flex-1 truncate font-mono text-base tracking-[0.02em] sm:tracking-[0.08em]">
                {revealed ? <PasswordText password={wifi.password} /> : PASSWORD_MASK}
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
              <Button size="sm" variant="outline" isIconOnly aria-label="Copy password" onPress={copy}>
                {copied ? <Check size={14} /> : <Copy size={14} />}
              </Button>
            </div>
          ) : (
            <p className="text-sm text-default-400">None — it is an open network</p>
          )}
          <div>
            <Button size="sm" variant="primary" startContent={<QrCode size={13} />} onPress={onJoin}>
              Show to join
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
      <p className={eyebrow}>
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
                <Link to={`/networks/${n.id}`} className="font-mono text-primary-300 hover:underline">
                  {n.subnet}
                </Link>
                {n.description ? ` ${n.description}` : ""} · <span className="font-mono">{n.hosts}</span>{" "}
                {n.hosts === 1 ? "host" : "hosts"}
              </span>
            </span>
          ))
        ) : (
          <>
            <NetworkIcon size={14} className="mt-0.5 text-default-400" aria-hidden />
            <span className="text-default-400">no network mapped, clients not counted</span>
          </>
        )}
      </div>
    </div>
  );
}

const row = "grid items-center gap-x-4 gap-y-0.5 border-t border-foreground/[0.06] px-4 py-3 text-[13px] sm:px-5";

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
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => {
    setEditing(null);
    setJoining(null);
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

  if (wifiQuery.isLoading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner color="accent" size="lg" />
      </div>
    );
  }
  if (notFound || (!wifi && !wifiQuery.isError)) {
    return (
      <EmptyState
        icon={<WifiIcon size={24} />}
        title="Wi-Fi not found"
        description="It may have been deleted, it is outside the current scope, or the link is stale."
        action={{ label: "Back to Wi-Fi", icon: <ArrowLeft size={14} />, onClick: () => navigate("/wifis") }}
      />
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
      <Link
        to="/wifis"
        className="mb-4 inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.18em] text-default-400 hover:text-foreground"
      >
        <ArrowLeft size={13} aria-hidden /> Wi-Fi
      </Link>

      <header className="mb-5 flex flex-wrap items-start gap-4">
        <div className="flex h-[60px] w-[60px] shrink-0 items-center justify-center rounded-2xl border border-foreground/[0.08] bg-content1 text-primary-300">
          <WifiIcon size={26} aria-hidden />
        </div>
        <div className="min-w-0 flex-1">
          <h1 className="break-all font-mono text-[26px] font-medium leading-tight tracking-tight sm:text-[28px]">{wifi.ssid}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <SecurityChip security={wifi.security} />
            <BandChips band={wifi.band} />
            {overview && (
              <>
                <span className="inline-flex h-5 items-center gap-1 rounded-full border border-foreground/[0.08] px-2 font-mono text-[10.5px] text-default-400">
                  <MapPin size={10} aria-hidden /> {plural(overview.sites.length, "site")}
                </span>
                <span className="inline-flex h-5 items-center gap-1 rounded-full border border-foreground/[0.08] px-2 font-mono text-[10.5px] text-default-400">
                  <Users size={10} aria-hidden /> {plural(overview.clients, "client")}
                </span>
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

      <div className="@container mb-3.5">
        <div
          className="grid grid-cols-1 gap-3.5 @3xl:[grid-template-columns:var(--cols)]"
          style={{ "--cols": `minmax(0,1.45fr) repeat(${reachCols}, minmax(0,1fr))` } as React.CSSProperties}
        >
          <JoinTile wifi={wifi} onJoin={() => setJoining(wifi)} />
          {overview &&
            (overview.sites.length ? (
              overview.sites.map((s) => <ReachTile key={s.site_id} site={s} overview={overview} />)
            ) : (
              <div className={tile}>
                <p className={eyebrow}>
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
        <SiteSection
          title="Networks it feeds"
          count={overview.networks.length}
          hint={
            <>
              {overview.networks.length > 0 && <span>{plural(overview.clients, "host")} across them</span>}
              <OpenInLink to="/networks">Open in Networks</OpenInLink>
            </>
          }
        >
          {overview.networks.length ? (
            overview.networks.map((n) => (
              <div key={n.id} className={`${row} grid-cols-[minmax(0,1fr)_auto] @xl:grid-cols-[180px_minmax(0,1fr)_160px_90px]`}>
                <Link to={`/networks/${n.id}`} className="font-mono font-medium text-foreground hover:text-primary-300">
                  {n.subnet}
                  {n.vlan != null && <span className="ml-2 font-normal text-default-400">VLAN {n.vlan}</span>}
                </Link>
                <span className="truncate text-default-500 @max-xl:hidden">{n.description ?? "—"}</span>
                <span className="inline-flex items-center gap-1.5 truncate text-default-500 @max-xl:hidden">
                  <MapPin size={12} className="text-default-400" aria-hidden />
                  {siteName.get(n.site_id) ?? "—"}
                </span>
                <span className="text-right font-mono tabular-nums text-default-500">{plural(n.hosts, "host")}</span>
              </div>
            ))
          ) : (
            <p className="border-t border-foreground/[0.06] px-4 py-4 text-[13px] text-default-400 sm:px-5">
              No network is mapped to {wifi.ssid}. Map the subnet its clients land on (Networks › Edit › Wi-Fi) to count them.
            </p>
          )}
        </SiteSection>
      )}

      {overview && (
        <SiteSection
          title="Broadcast by"
          count={overview.aps.length}
          hint={<OpenInLink to="/appliances">Open in Appliances</OpenInLink>}
        >
          {overview.aps.length ? (
            overview.aps.map((a) => (
              <div key={a.id} className={`${row} grid-cols-[minmax(0,1fr)_auto] @xl:grid-cols-[180px_minmax(0,1fr)_160px]`}>
                <span className="inline-flex min-w-0 items-center gap-2">
                  <Router size={14} className="shrink-0 text-appliance" aria-hidden />
                  <span className="truncate font-mono">{a.name}</span>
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
            ))
          ) : (
            <p className="border-t border-foreground/[0.06] px-4 py-4 text-[13px] text-default-400 sm:px-5">
              No access point is recorded broadcasting {wifi.ssid}. Tick it on the AP in Appliances.
            </p>
          )}
        </SiteSection>
      )}

      <footer className="mt-1 flex flex-wrap items-center gap-x-5 gap-y-2 px-1 text-[11.5px] text-default-400">
        <UuidChip value={wifi.id} truncate={false} />
        <When label="Created" iso={wifi.created_at} />
        <When label="Updated" iso={wifi.updated_at} />
      </footer>

      <WifiJoinSheet wifi={joining} onClose={() => setJoining(null)} />
      <WifiFormModal
        isOpen={editing !== null}
        onClose={() => setEditing(null)}
        wifi={editing}
        onDeleted={() => navigate("/wifis")}
      />
      <ConfirmDialog
        isOpen={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => deleteMutation.mutate()}
        title={`Delete "${wifi.ssid}"?`}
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
