import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Spinner } from "@heroui/react";
import { ListOrdered, RefreshCw } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { Trans, useTranslation } from "react-i18next";

import { SubnetPlace } from "@/components/common/SubnetPlace";
import { listNetworkAddresses } from "@/api/endpoints/networks";
import { listWifis } from "@/api/endpoints/wifis";
import type { NetworkAddress, Wifi } from "@/api/schemas";
import { EmptyState } from "@/components/common/EmptyState";
import { eyebrow, section } from "@/components/common/Section";
import { ToggleSwitch } from "@/components/ui/fields";
import i18n, { locale } from "@/i18n";
import { madeWith } from "@/lib/infra/draw";
import type { InfraModel, SiteModel } from "@/lib/infra/model";
import { buildSiteSheet, compactAddresses, hostPart, MM, type Item, type SheetNetwork, type SheetOptions, type SheetPage, type SiteSheet, type Tag } from "@/lib/infra/sheet";
import { usePersistedChoice } from "@/lib/usePersistedChoice";
import { bandNumber, parseBands } from "@/lib/wifi";

const ON_OFF = ["on", "off"] as const;
/** One option, kept per viewer in localStorage. */
function useFlag(key: keyof SheetOptions, fallback: boolean) {
  const [v, set] = usePersistedChoice(`ipmaze.infra.sheet.${key}`, ON_OFF, fallback ? "on" : "off");
  return [v === "on", (b: boolean) => set(b ? "on" : "off")] as const;
}

const OPTIONS: (keyof SheetOptions)[] = ["vms", "vips", "dhcp", "mac"];
const TAGS: Tag[] = ["GW", "RTR", "SW", "AP", "VIP", "VM", "RES", "PUB", "VNET", "IGW", "NAT", "VPN", "LB"];
/** Explained only on a sheet that has one. */
const WHEN_USED: Tag[] = ["PUB", "VNET", "IGW", "NAT", "VPN", "LB"];

const mm = (n: number) => `${n}mm`;
/** A millimetre in CSS px: the preview scales the paper to the pane. */
const PX_PER_MM = 96 / 25.4;
const PAGE_GAP = 18;
const nowrap = "overflow-hidden text-ellipsis whitespace-nowrap";

/**
 * The Sheet view of /infrastructure (#263): a printable A4 IP directory of
 * the shown sites. The options sit on the left, the pages on the right,
 * scaled to the pane; the same pages are portalled to <body> for the
 * browser's print (`.print-only.print-sheet` in globals.css).
 */
export function IpSheet({ model, sites, version }: { model: InfraModel; sites: SiteModel[]; version: string | null }) {
  const { t } = useTranslation(["infrastructure", "common"]);
  const opts: Record<keyof SheetOptions, ReturnType<typeof useFlag>> = {
    vms: useFlag("vms", true),
    vips: useFlag("vips", true),
    dhcp: useFlag("dhcp", true),
    mac: useFlag("mac", false),
  };
  const options: SheetOptions = {
    vms: opts.vms[0],
    vips: opts.vips[0],
    dhcp: opts.dhcp[0],
    mac: opts.mac[0],
  };
  const optionsKey = JSON.stringify(options);

  const networks = useMemo(() => sites.flatMap((s) => s.networks), [sites]);
  // The Networks page's own query and cache key, one per network.
  const addressQs = useQueries({
    queries: networks.map((n) => ({ queryKey: ["networks", n.id, "addresses"], queryFn: () => listNetworkAddresses(n.id) })),
  });
  const wifisQ = useQuery({ queryKey: ["wifis"], queryFn: listWifis });
  const loading = wifisQ.isLoading || addressQs.some((q) => q.isLoading);
  const failed = [wifisQ, ...addressQs].find((q) => q.error);
  const stamp = addressQs.map((q) => q.dataUpdatedAt).join(",");

  const sheets = useMemo(() => {
    if (loading) return [];
    const addresses = new Map<string, NetworkAddress[]>();
    networks.forEach((n, i) => addressQs[i]?.data && addresses.set(n.id, addressQs[i].data!));
    const wifis = new Map<string, Wifi>((wifisQ.data ?? []).map((w) => [w.id, w]));
    return sites.map((s) => buildSiteSheet(s, model, addresses, wifis, JSON.parse(optionsKey) as SheetOptions));
    // `stamp` stands for the address queries' data (a new array each render);
    // the language, for the words the rows are built with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, sites, networks, model, wifisQ.data, stamp, optionsKey, i18n.language]);
  const total = sheets.reduce((t, s) => t + s.pages.length, 0);
  const rows = sheets.reduce((t, s) => t + s.rows, 0);
  const printed = new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeStyle: "short" }).format(new Date());

  const pages = sheets.flatMap((s) =>
    s.pages.map((p, i) => <Page key={`${s.site.id}-${i}`} sheet={s} page={p} n={i + 1} of={s.pages.length} printed={printed} version={version} mac={options.mac} />)
  );

  // The paper keeps its size; the preview scales it to the pane's width.
  const pane = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const el = pane.current;
    if (!el) return;
    const fit = () => setScale(Math.min(1, (el.clientWidth - 32) / (MM.pageW * PX_PER_MM)));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const listed = networks.length > 0 || sheets.some((s) => s.components.length > 0);
  const ready = !loading && !failed && listed;

  return (
    <div className="mb-4 flex min-h-0 flex-1 flex-col gap-4 md:flex-row">
      <div className="flex shrink-0 flex-col gap-3 md:w-[300px]">
        <div className={`${section} px-4 py-3.5`}>
          <h2 className={`${eyebrow} mb-3`}>{t("sheet.onTheSheet")}</h2>
          <div className="flex flex-col gap-3">
            {OPTIONS.map((key) => {
              const [on, set] = opts[key];
              return (
                <ToggleSwitch key={key} size="sm" isSelected={on} onValueChange={set}>
                  <span className="flex flex-col">
                    <span className="text-[13px] text-default-700">{t(`sheet.options.${key}.label`)}</span>
                    <span className="text-xs text-default-400">{t(`sheet.options.${key}.hint`)}</span>
                  </span>
                </ToggleSwitch>
              );
            })}
          </div>
        </div>
        {ready && (
          <p className="px-1 text-xs leading-relaxed text-default-400">
            <Trans t={t} i18nKey="sheet.summary" count={total} values={{ rows }} components={{ mono: <span className="font-mono text-default-600" /> }} />
          </p>
        )}
      </div>

      <div
        ref={pane}
        className="relative min-h-[420px] flex-1 overflow-auto rounded-[20px] border border-foreground/[0.08] bg-default-100/60 p-4 max-md:-mx-4 max-md:rounded-none max-md:border-x-0"
      >
        {loading ? (
          <div className="flex h-full items-center justify-center">
            <Spinner color="accent" size="lg" />
          </div>
        ) : failed ? (
          <EmptyState
            icon={<ListOrdered size={22} aria-hidden />}
            title={t("sheet.loadFailed")}
            description={(failed.error as Error).message}
            action={{ label: t("common:actions.retry"), icon: <RefreshCw size={14} />, onClick: () => [wifisQ, ...addressQs].forEach((q) => void q.refetch()) }}
          />
        ) : !listed ? (
          <EmptyState icon={<ListOrdered size={22} aria-hidden />} title={t("sheet.noNetworks")} description={t("sheet.noNetworksHint")} />
        ) : (
          <div className="mx-auto" style={{ width: MM.pageW * PX_PER_MM * scale, height: (total * (MM.pageH * PX_PER_MM + PAGE_GAP) - PAGE_GAP) * scale }}>
            <div className="flex origin-top-left flex-col" style={{ gap: PAGE_GAP, transform: `scale(${scale})`, width: MM.pageW * PX_PER_MM }}>
              {pages}
            </div>
          </div>
        )}
      </div>

      {ready &&
        createPortal(
          <div className="print-only print-sheet">
            <style>{"@page { size: A4; margin: 0; }"}</style>
            {pages}
          </div>,
          document.body
        )}
    </div>
  );
}

function TagMark({ tag, inverse }: { tag: Tag; inverse?: boolean }) {
  const { t } = useTranslation(["infrastructure", "common"]);
  return (
    <span
      className={`inline-block rounded-[0.8mm] border border-black font-mono font-semibold ${inverse ? "bg-black text-white" : ""}`}
      style={{ fontSize: mm(2.1), lineHeight: 1.25, padding: "0 0.7mm", borderWidth: "0.2mm", marginRight: "0.6mm" }}
    >
      {t(`sheet.tags.${tag}`)}
    </span>
  );
}

/** One A4 page, black on white, in millimetres — never themed. */
function Page({ sheet, page, n, of, printed, version, mac }: { sheet: SiteSheet; page: SheetPage; n: number; of: number; printed: string; version: string | null; mac: boolean }) {
  const { t } = useTranslation(["infrastructure", "common"]);
  // The site's own page, not this sheet again: what a phone in front of the wall wants (#265).
  const url = `${window.location.origin}/sites/${sheet.site.id}`;
  const count = sheet.networks.length;
  return (
    <div
      className="sheet-page relative flex shrink-0 flex-col overflow-hidden bg-white font-sans text-black shadow-lg"
      style={{ width: mm(MM.pageW), height: mm(MM.pageH), padding: `${mm(MM.padTop)} ${mm(MM.padX)} ${mm(MM.padBottom)}`, fontSize: mm(2.9), lineHeight: 1.3 }}
    >
      {/* MM.head is the header AND the 3 mm under its rule. */}
      <header className="flex shrink-0 items-start" style={{ height: mm(MM.head - 3), gap: mm(4), paddingBottom: mm(2.5), borderBottom: "0.5mm solid #000" }}>
        {/* The app's own logo, in colour: the one thing on the page that is
            not black on white (`print-color-adjust` keeps its tile, #264). */}
        <img src="/logo.svg" alt="IPMaze" className="shrink-0" style={{ width: mm(11), height: mm(11) }} />
        <div className="min-w-0 flex-1" style={{ marginLeft: mm(-1) }}>
          <h2 className={`font-bold ${nowrap}`} style={{ fontSize: mm(6.4), lineHeight: 1.1, letterSpacing: "-0.02em" }}>
            {sheet.site.name}
          </h2>
          <p style={{ fontSize: mm(2.8), marginTop: mm(1.2) }}>
            {page.first ? t("sheet.heading", { count }) : t("sheet.headingCont", { count })}
          </p>
        </div>
        <div className="text-right" style={{ fontSize: mm(2.5), lineHeight: 1.45 }}>
          <Trans t={t} i18nKey="sheet.printed" values={{ date: printed }} components={{ b: <b style={{ fontSize: mm(3) }} /> }} />
          <br />
          {t("sheet.pageOf", { n, of })}
          <br />
          {t("sheet.scan")}
        </div>
        <QRCodeSVG value={url} level="M" marginSize={0} style={{ width: mm(13.5), height: mm(13.5), flex: "none" }} />
      </header>
      <div className="shrink-0" style={{ height: mm(3) }} />

      {page.first && <WayOutStrip sheet={sheet} />}

      <div className="flex min-h-0 flex-1" style={{ gap: mm(MM.colGap) }}>
        {page.columns.map((col, i) => (
          <div key={i} className="min-w-0 flex-1 overflow-hidden">
            {col.map((it, j) => (
              <SheetItem key={j} item={it} mac={mac} />
            ))}
          </div>
        ))}
      </div>

      <footer className="flex shrink-0 items-end justify-between" style={{ height: mm(MM.foot), borderTop: "0.2mm solid #000", fontSize: mm(2.3), gap: mm(4) }}>
        <span>
          {/* A cloud site's legend holds its own tags only, to stay on two lines. */}
          {TAGS.filter(
            (tag) =>
              (!sheet.site.cloud && !WHEN_USED.includes(tag)) ||
              (tag === "GW" ? sheet.networks.some((net) => net.rows.some((r) => r.gateway)) : [...sheet.components, ...sheet.networks.flatMap((net) => net.rows)].some((r) => r.tag === tag)),
          ).map((tag, i) => (
            <span key={tag}>
              {i > 0 && " · "}
              {/* at a cloud site a tag never parts from its words */}
              <span className={sheet.site.cloud ? "whitespace-nowrap" : undefined}>
                <TagMark tag={tag} inverse={tag === "GW"} /> {t(`sheet.legend.${tag}`)}
              </span>
            </span>
          ))}
        </span>
        <span className="shrink-0 text-right">
          {madeWith(version)}
        </span>
      </footer>
    </div>
  );
}

/** One box of the strip: a value over a line, or up to `STRIP_ROWS` rows. */
interface StripItem { label: string; value?: ReactNode; line?: ReactNode; rows?: [address: string, names: string][] }
/** The note column of a row without MACs, in millimetres. */
const NOTE_W = 16;
const STRIP_ROWS = 3;
const STRIP_PAD = 2.6;
/** A box's share of the strip: one with rows is twice as wide, one with a long
 *  address as wide as it needs. */
const stripShare = (b: StripItem) => (b.rows ? 2 : typeof b.value === "string" ? Math.min(2.4, Math.max(1, b.value.length / 11)) : 1);

/** `room`: the millimetres its text has. An address too long for it at the
 *  usual size is set smaller, never cut (JetBrains Mono advances 0.6 em). */
function StripBox({ item, room, first }: { item: StripItem; room: number; first: boolean }) {
  const { label, value, line, rows } = item;
  const size = typeof value === "string" ? Math.max(2, Math.min(3.6, room / (0.6 * value.length))) : 3.6;
  return (
    <div className="min-w-0" style={{ flex: stripShare(item), padding: `${mm(2)} ${mm(STRIP_PAD)}`, borderLeft: first ? undefined : "0.2mm solid #000" }}>
      <div className="font-bold uppercase" style={{ fontSize: mm(2.1), letterSpacing: "0.14em" }}>
        {label}
      </div>
      {rows ? (
        <div style={{ marginTop: mm(0.6) }}>
          {rows.map(([address, names]) => (
            <div key={address} className={nowrap} style={{ fontSize: mm(2.3), lineHeight: mm(3.2) }}>
              <b className="font-mono font-semibold" style={{ fontSize: mm(2.7), marginRight: mm(1.4) }}>
                {address}
              </b>
              {names}
            </div>
          ))}
        </div>
      ) : (
        <>
          <div className={`font-mono font-semibold ${nowrap}`} style={{ fontSize: mm(size), lineHeight: mm(4.7), margin: `${mm(0.8)} 0 ${mm(0.4)}` }}>
            {value}
          </div>
          <div className={nowrap} style={{ fontSize: mm(2.3) }}>
            {line}
          </div>
        </>
      )}
    </div>
  );
}

/** "WPA2 5 GHz", "open 2.4/5 GHz": one SSID's line in the strip. */
const wifiLine = (w: { security: string | null; band: string | null }) => {
  const bands = parseBands(w.band).map(bandNumber).join("/");
  return [w.security ?? i18n.t("infrastructure:sheet.strip.open"), bands && i18n.t("infrastructure:sheet.strip.ghz", { bands })].filter(Boolean).join(" ");
};

/** The way out, first page only: the Internet lines (and the
 *  site's public address when no line has one), the router (or the bare
 *  gateway, said as such), DNS, the SSIDs, the meshes — each only when
 *  recorded. */
function WayOutStrip({ sheet }: { sheet: SiteSheet }) {
  const { t } = useTranslation(["infrastructure", "common"]);
  const w = sheet.wayOut;
  const boxes: (StripItem & { key: string })[] = [];
  // one box per recorded Internet line (#361), and the site's address when none of them has one
  w.uplinks.forEach((u, k) => boxes.push({ key: `u${k}`, label: u.title, value: u.address ?? "—", line: u.line }));
  if (w.internet && !w.uplinks.some((u) => u.address)) boxes.push({ key: "i", label: t("scene.internet"), value: w.internet.address, line: w.internet.line });
  // several routers: one row per address, a pair on its one gateway
  const reached = [...new Set(w.routers.map((r) => r.address))].map((a): [string, string] => [a, w.routers.filter((r) => r.address === a).map((r) => r.name).join(" · ")]);
  if (reached.length) {
    const rows = reached.length > STRIP_ROWS ? [...reached.slice(0, STRIP_ROWS - 1), [`+${reached.length - STRIP_ROWS + 1}`, ""] as [string, string]] : reached;
    boxes.push({ key: "r", label: t("sheet.strip.routers", { count: w.routers.length }), ...(reached.length > 1 ? { rows } : { value: reached[0][0], line: reached[0][1] }) });
  } else if (w.gateways.length) boxes.push({ key: "g", label: t("sheet.strip.gateways", { count: w.gateways.length }), value: compactAddresses(w.gateways), line: t(sheet.site.cloud ? "sheet.strip.provider" : "sheet.strip.noRouter") });
  if (w.dns.length) boxes.push({ key: "d", label: t("sheet.strip.dns"), value: compactAddresses(w.dns.map((d) => d.address)), line: w.dns.map((d) => d.name ?? "—").join(" · ") });
  if (w.wifis.length)
    boxes.push({
      key: "w",
      label: t("common:entities.wifi"),
      value: <span className="font-sans">{w.wifis.map((x) => x.ssid).join(" · ")}</span>,
      // What each one is, never its password (#313): that is printed from the Wi-Fi's page.
      line: w.wifis.map(wifiLine).join(" · "),
    });
  // A mesh's routers here, by their address on it (#359).
  if (w.meshes.length)
    boxes.push({
      key: "m",
      label: t("sheet.strip.meshes", { count: w.meshes.length }),
      value: w.meshes.some((x) => x.ips.length) ? compactAddresses(w.meshes.flatMap((x) => x.ips)) : "—",
      line: w.meshes.map((x) => `${x.name} · ${x.provider}`).join(" · "),
    });
  if (!boxes.length) boxes.push({ key: "n", label: t("sheet.strip.wayOut"), value: "—", line: t("sheet.strip.nothing") });
  // what the borders and the paddings leave, by share
  const share = (MM.pageW - 2 * MM.padX - 0.8 - boxes.length * (2 * STRIP_PAD + 0.2)) / boxes.reduce((n, b) => n + stripShare(b), 0);
  return (
    <div className="flex shrink-0 overflow-hidden" style={{ height: mm(MM.strip), marginBottom: mm(MM.stripGap), border: "0.4mm solid #000", borderRadius: mm(2) }}>
      {boxes.map((b, i) => (
        <StripBox key={b.key} item={b} room={share * stripShare(b)} first={i === 0} />
      ))}
    </div>
  );
}

function NetHead({ net, cont }: { net: SheetNetwork; cont?: boolean }) {
  const { t } = useTranslation(["infrastructure", "common"]);
  const n = net.network;
  const meta: ReactNode[] = [
    n.gateway ? (
      <Trans t={t} i18nKey="sheet.net.gw" values={{ gw: n.gateway }} components={{ b: <b className="font-mono font-semibold" /> }} />
    ) : (
      t("sheet.net.noGateway")
    ),
  ];
  if (n.dhcp_dns?.length) meta.push(t("sheet.net.dns", { list: n.dhcp_dns.join(", ") }));
  if (n.dhcp_start && n.dhcp_end) meta.push(t("sheet.net.dhcp", { from: hostPart(n.dhcp_start, n.subnet), to: hostPart(n.dhcp_end, n.subnet) }));
  if (net.ssids.length) meta.push(<Trans t={t} i18nKey="sheet.net.wifi" values={{ ssid: net.ssids.join(", ") }} components={{ b: <b /> }} />);
  const name = [n.description, cont ? t("sheet.cont") : null].filter(Boolean).join(" · ");
  return (
    <div style={{ paddingTop: mm(MM.netTop) }}>
      <div className="flex items-center bg-black text-white" style={{ height: mm(MM.netBar), padding: `0 ${mm(1.8)}`, gap: mm(2), borderRadius: mm(1) }}>
        <b className="shrink-0 font-mono" style={{ fontSize: mm(3.3) }}>
          {n.subnet}
          <SubnetPlace id={n.id} siteShown className="text-white" />
        </b>
        {n.vlan != null && !cont && (
          <span className="shrink-0 font-mono" style={{ fontSize: mm(2.5) }}>
            VLAN {n.vlan}
          </span>
        )}
        <span className={`ml-auto font-semibold ${nowrap}`} style={{ fontSize: mm(2.7) }}>
          {name}
        </span>
      </div>
      {!cont && (
        <div className={nowrap} style={{ height: mm(MM.netMeta), fontSize: mm(2.35), padding: `${mm(0.8)} ${mm(1.8)} 0`, borderBottom: "0.3mm solid #000" }}>
          {meta.map((m, i) => (
            <span key={i}>
              {i > 0 && " · "}
              {m}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function SheetItem({ item, mac }: { item: Item; mac: boolean }) {
  const { t } = useTranslation(["infrastructure", "common"]);
  switch (item.kind) {
    case "head":
      return <NetHead net={item.net} />;
    case "cont":
      return <NetHead net={item.net} cont />;
    case "components":
      return (
        <div style={{ paddingTop: mm(MM.netTop) }}>
          <div className="flex items-center bg-black text-white" style={{ height: mm(MM.netBar), padding: `0 ${mm(1.8)}`, borderRadius: mm(1) }}>
            <span className={`font-semibold ${nowrap}`} style={{ fontSize: mm(2.7) }}>
              {[t("sheet.components"), item.cont ? t("sheet.cont") : null].filter(Boolean).join(" · ")}
            </span>
          </div>
        </div>
      );
    case "gap":
      return <div style={{ height: mm(item.h) }} />;
    case "empty":
      return (
        <div className="italic" style={{ height: mm(item.h), fontSize: mm(2.4), padding: `${mm(0.9)} ${mm(1.8)} 0` }}>
          {t("sheet.net.noAddress")}
        </div>
      );
    case "dhcp":
      return (
        <div className="font-mono" style={{ height: mm(item.h), fontSize: mm(MM.dhcpFont), padding: `${mm(MM.dhcpTop)} ${mm(1.8)} 0` }}>
          {item.lines.map((l, i) => {
            // The first line opens with "On DHCP · N", set in bold.
            const cut = i === 0 ? l.indexOf("  ") : -1;
            return (
              <div key={i} className="whitespace-pre" style={{ height: mm(MM.dhcpLine), lineHeight: mm(MM.dhcpLine) }}>
                {cut > 0 ? (
                  <>
                    <b>{l.slice(0, cut)}</b>
                    {l.slice(cut)}
                  </>
                ) : (
                  l
                )}
              </div>
            );
          })}
        </div>
      );
    case "row": {
      const r = item.row;
      const last = r.ip.lastIndexOf(".");
      return (
        <div
          className="grid items-center whitespace-nowrap"
          style={{
            height: mm(item.h),
            gridTemplateColumns: mac ? "23mm 25mm 27mm 1fr" : "24mm 30mm 13mm 1fr",
            gap: mm(1.2),
            padding: `0 ${mm(1.8)}`,
            borderBottom: "0.15mm solid #bbb",
            fontSize: mm(2.7),
            background: r.gateway ? "#eee" : undefined,
          }}
        >
          {/* an IPv4 fits; a longer range or IPv6 is set smaller, never cut */}
          <span className="font-mono" style={{ fontSize: mm(r.ip.length > 15 ? 23 / (0.6 * r.ip.length) : 2.8) }}>
            {r.ip.slice(0, last + 1)}
            <b>{r.ip.slice(last + 1)}</b>
          </span>
          <span className={`font-mono font-medium ${nowrap}`}>
            {r.name}
            {r.iface && (
              <span className="font-normal" style={{ fontSize: mm(2.3), color: "#555" }}>
                {" "}
                {r.iface}
              </span>
            )}
          </span>
          {mac && (
            <span className={`font-mono ${nowrap}`} style={{ fontSize: mm(2.3) }}>
              {r.mac ?? ""}
            </span>
          )}
          <span className={nowrap}>
            {r.gateway && <TagMark tag="GW" inverse />}
            {r.tag && <TagMark tag={r.tag} />}
          </span>
          {!mac && (
            <span className={nowrap} style={{ fontSize: mm(2.3), color: "#444" }}>
              {r.publicAddress && (
                // Set smaller when long, so the address is never the part cut.
                <span style={{ fontSize: mm(Math.min(2.3, NOTE_W / (0.57 * r.publicAddress.length))), color: "#000" }}>{r.publicAddress}</span>
              )}
              {r.publicAddress && r.note && " · "}
              {r.note}
            </span>
          )}
        </div>
      );
    }
  }
}
