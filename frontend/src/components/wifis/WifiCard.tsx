import { memo, useState, type MouseEvent } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";
import { Check, Copy, EyeOff, KeyRound, LaptopMinimal, Lock, LockOpen, MapPin, Network as NetworkIcon, Pencil, QrCode, Router, TriangleAlert } from "lucide-react";

import { SubnetPlace } from "@/components/common/SubnetPlace";
import type { WifiOverview } from "@/api/schemas";
import type { OpenWifi } from "@/auth/WifiVaultContext";
import { card } from "@/components/common/Section";
import { Button } from "@/components/ui/Button";
import { cn, copyToClipboard } from "@/lib/utils";
import { canJoinByQr, passwordMissing } from "@/lib/wifi";
import { BandChips, SecurityChip } from "./parts";

export interface WifiCardProps {
  wifi: OpenWifi;
  /** Undefined while the overview loads, or if it failed. */
  overview: WifiOverview | undefined;
  canWrite: boolean;
  onJoin: (wifi: OpenWifi) => void;
  onEdit: (wifi: OpenWifi) => void;
}

const stop = (e: MouseEvent) => e.stopPropagation();

/** Where it reaches: each site with a glyph per path (AP, network). */
function Reach({ o }: { o: WifiOverview }) {
  const { t } = useTranslation("wifis");
  if (o.sites.length === 0) return <span className="text-default-400">{t("card.noSite")}</span>;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
      {o.sites.map((s, i) => (
        <span key={s.site_id} className="inline-flex items-center gap-1">
          {i > 0 && <span className="text-default-400">·</span>}
          <Link to={`/sites/${s.site_id}`} onClick={stop} className="font-medium text-foreground hover:underline underline-offset-2">
            {s.name}
          </Link>
          <span className="inline-flex gap-0.5 text-default-400">
            {s.via_ap_ids.length > 0 && <Router size={11} aria-label={t("card.viaAp")} />}
            {s.via_network_ids.length > 0 && <NetworkIcon size={11} aria-label={t("card.viaNetwork")} />}
          </span>
        </span>
      ))}
    </span>
  );
}

/** The networks mapped to it: where its traffic lands. */
function Networks({ o }: { o: WifiOverview }) {
  const { t } = useTranslation("wifis");
  if (o.networks.length === 0) return <span className="text-default-400">{t("card.noNetwork")}</span>;
  return (
    <span className="min-w-0 truncate">
      {o.networks.map((n, i) => (
        <span key={n.id}>
          {i > 0 && <span className="text-default-400">, </span>}
          <span className="font-mono text-xs text-foreground">{n.subnet}</span>
          <SubnetPlace id={n.id} />
          {n.description && <span className="text-default-400"> {n.description}</span>}
        </span>
      ))}
    </span>
  );
}

export const WifiCard = memo(function WifiCard({ wifi, overview, canWrite, onJoin, onEdit }: WifiCardProps) {
  const { t } = useTranslation(["wifis", "common"]);
  const navigate = useNavigate();
  const [copied, setCopied] = useState(false);
  const enterprise = !canJoinByQr(wifi.security);
  const missing = passwordMissing(wifi);
  const open = () => {
    // A drag that selected text is not a click on the card.
    if (window.getSelection()?.toString()) return;
    navigate(`/wifis/${wifi.id}`);
  };
  const copy = async () => {
    if (wifi.password && (await copyToClipboard(wifi.password))) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }
  };

  return (
    <article
      onClick={open}
      className={cn(
        card,
        "group relative flex min-w-0 cursor-pointer flex-col overflow-hidden transition-[border-color,box-shadow]",
        "hover:border-primary/40 hover:shadow-lg",
        "has-[[data-card-link]:focus-visible]:ring-2 has-[[data-card-link]:focus-visible]:ring-primary"
      )}
    >
      <div className="flex flex-1 flex-col gap-3 px-4 pb-3.5 pt-4">
        <div className="min-w-0">
          <h2 className="truncate font-mono text-lg font-medium leading-tight">
            <Link to={`/wifis/${wifi.id}`} data-card-link onClick={stop} className="text-foreground outline-none">
              {wifi.ssid}
            </Link>
          </h2>
          {wifi.description && (
            <p className="mt-0.5 truncate text-xs text-default-400" title={wifi.description}>
              {wifi.description}
            </p>
          )}
        </div>

        <div className="flex flex-wrap gap-1.5">
          <SecurityChip security={wifi.security} />
          <BandChips band={wifi.band} />
        </div>

        {overview && (
          <div className="grid grid-cols-[14px_minmax(0,1fr)] items-center gap-x-[9px] gap-y-[7px] text-[13px]">
            <MapPin size={14} className="text-default-400" aria-label={t("card.reaches")} />
            <Reach o={overview} />
            <NetworkIcon size={14} className="text-default-400" aria-label={t("common:entities.networks")} />
            <Networks o={overview} />
            <Router size={14} className="text-default-400" aria-hidden />
            <span className="min-w-0 truncate text-xs text-default-400">
              {overview.aps.length > 0 ? (
                <Trans
                  t={t}
                  i18nKey="card.broadcastBy"
                  values={{ aps: overview.aps.map((a) => a.name).join(", ") }}
                  components={{ mono: <span className="font-mono text-default-500" /> }}
                />
              ) : (
                t("card.noAp")
              )}
            </span>
            {/* Clients are recorded by hand (#204): a line only when there are some. */}
            {overview.clients.length > 0 && (
              <>
                <LaptopMinimal size={14} className="text-default-400" aria-hidden />
                <span className="text-xs text-default-500">
                  <Trans
                    t={t}
                    i18nKey="card.clients"
                    count={overview.clients.length}
                    components={{ mono: <span className="font-mono" /> }}
                  />
                </span>
              </>
            )}
          </div>
        )}
      </div>

      <div className="mt-auto flex items-center gap-1.5 border-t border-foreground/[0.06] px-3 py-2.5" onClick={stop}>
        {enterprise ? (
          // 802.1X (#518): nothing shared to show, copy or print.
          <span className="flex min-w-0 items-center gap-1.5 px-1 text-xs text-default-400">
            <KeyRound size={13} className="shrink-0" aria-hidden />
            <span className="truncate">{t("enterprise.cardLine")}</span>
          </span>
        ) : wifi.hidden ? (
          // Not in this access (#742): whether one is recorded isn't known.
          <span className="flex min-w-0 items-center gap-1.5 px-1 text-xs text-default-400">
            <EyeOff size={13} className="shrink-0" aria-hidden />
            <span className="truncate">{t("card.passwordHidden")}</span>
          </span>
        ) : missing ? (
          // Its password isn't recorded (#706): nothing to show or copy.
          <span className="flex min-w-0 items-center gap-1.5 px-1 text-xs text-warning">
            <TriangleAlert size={13} className="shrink-0" aria-hidden />
            <span className="truncate">{t("card.passwordMissing")}</span>
          </span>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            className="border border-primary/35 bg-primary/[0.13] text-link hover:bg-primary/20"
            startContent={<QrCode size={13} />}
            onPress={() => onJoin(wifi)}
          >
            {t("card.showToJoin")}
          </Button>
        )}
        {enterprise || missing || wifi.hidden ? null : wifi.sealed ? (
          // Encrypted and this tab is locked (#351): nothing to copy.
          <Button size="sm" variant="outline" isDisabled startContent={<Lock size={13} />}>
            {t("vault.locked")}
          </Button>
        ) : wifi.password ? (
          <Button size="sm" variant="outline" startContent={copied ? <Check size={13} /> : <Copy size={13} />} onPress={copy}>
            {copied ? t("common:actions.copied") : t("card.copyPassword")}
          </Button>
        ) : (
          <Button size="sm" variant="outline" isDisabled startContent={<LockOpen size={13} />}>
            {t("card.noPassword")}
          </Button>
        )}
        {canWrite && (
          <Button
            size="sm"
            variant="ghost"
            isIconOnly
            aria-label={t("card.edit", { ssid: wifi.ssid })}
            className="ml-auto text-default-400"
            onPress={() => onEdit(wifi)}
          >
            <Pencil size={14} />
          </Button>
        )}
      </div>
    </article>
  );
});

