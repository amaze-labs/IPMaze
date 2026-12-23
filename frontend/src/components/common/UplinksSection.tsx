import { Link } from "react-router-dom";
import { Check, Globe, RadioTower } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { SiteOverview } from "@/api/schemas";
import { Chip } from "@/components/common/Chip";
import { Section } from "@/components/common/Section";
import { locale } from "@/i18n";
import { portTag } from "@/lib/ports";
import { uplinkDashed, uplinkKind, uplinkRole, uplinkSpeed } from "@/lib/uplinks";

/**
 * Internet lines (#361): one row per WAN port, or interface of a router host
 * (#597), that records an uplink, primary first — the line, the carrier, the
 * public address, the subscription and where it lands. "Seen" marks the line whose
 * address the agent last reported, as the site overview derived it; nothing
 * is guessed. Lines are recorded where they land (Edit port, Edit
 * interface), so the section is drawn only when there is one.
 *
 * The site page lists every router's lines, each linking to its router. The
 * router page (#522) lists its own: `onSelectPort` turns the port into a
 * button that opens it in the port inspector, without the router's name.
 * The page of a router host passes `hostId`: its own lines name only the
 * interface, one its peer holds for both links to the peer.
 */
export function UplinksSection({
  uplinks,
  onSelectPort,
  hostId,
}: {
  uplinks: SiteOverview["uplinks"];
  onSelectPort?: (portId: string) => void;
  hostId?: string;
}) {
  const { t } = useTranslation(["sites", "common"]);
  if (!uplinks.length) return null;
  return (
    <Section title={t("uplinks.title")} right={uplinks.length} className="mb-[18px]">
      <ul className="flex flex-col divide-y divide-foreground/[0.06]">
        {uplinks.map((u) => {
          const Icon = uplinkDashed(u) ? RadioTower : Globe;
          const speed = uplinkSpeed(u);
          const where = "ml-auto font-mono text-xs text-default-500";
          const port = u.port_number === null ? "" : portTag({ number: u.port_number, label: u.port_label, printed_number: u.printed_number, media: u.port_media, unnumbered_index: u.unnumbered_index }, "WAN ");
          const sharers = u.shared_with.filter((h) => h.host_id !== hostId);
          return (
            <li key={u.port_id ?? u.interface_id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-[13px]">
              <Icon size={14} className="shrink-0 text-default-400" aria-hidden />
              <span className="font-medium">{uplinkKind(u)}</span>
              <Chip uppercase tone={u.role === "failover" ? "muted" : "neutral"} dashed={u.role === "failover"}>
                {uplinkRole(u)}
              </Chip>
              {u.carrier && <span className="text-default-500">{u.carrier}</span>}
              {u.public_address && <span className="font-mono tabular-nums">{u.public_address}</span>}
              {speed && <span className="font-mono text-default-500 tabular-nums">{speed}</span>}
              {u.reported && (
                <span className="inline-flex items-center gap-1 text-xs text-success-fg">
                  <Check size={12} aria-hidden />
                  {t("uplinks.reported")}
                </span>
              )}
              {sharers.length > 0 && (
                <span className="text-xs text-default-500">
                  {t("uplinks.sharedWith", { hosts: new Intl.ListFormat(locale(), { type: "conjunction" }).format(sharers.map((h) => h.hostname)) })}
                </span>
              )}
              {u.host_id ? (
                u.host_id === hostId ? (
                  <span className={where}>{u.interface_label}</span>
                ) : (
                  <Link to={`/hosts/${u.host_id}`} className={`${where} hover:text-link`}>
                    {u.hostname} · {u.interface_label}
                  </Link>
                )
              ) : onSelectPort && u.port_id ? (
                <button type="button" onClick={() => onSelectPort(u.port_id!)} className={`${where} hover:text-link`}>
                  {port}
                </button>
              ) : (
                <Link to={`/appliances/${u.appliance_id}`} className={`${where} hover:text-link`}>
                  {u.appliance_name} · {port}
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
