import { Link } from "react-router-dom";
import { Check, Globe, RadioTower } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { SiteOverview } from "@/api/schemas";
import { Chip } from "@/components/common/Chip";
import { Section } from "@/components/common/Section";
import { portTag } from "@/lib/ports";
import { uplinkDashed, uplinkKind, uplinkRole, uplinkSpeed } from "@/lib/uplinks";

/**
 * Internet lines (#361): one row per WAN port that records an uplink,
 * primary first — the line, the carrier, the public address, the
 * subscription and the router port it lands on. "Seen" marks the line whose
 * address the agent last reported, as the site overview derived it; nothing
 * is guessed. Lines are recorded on the router's WAN port (Edit port), so
 * the section is drawn only when there is one.
 *
 * The site page lists every router's lines, each linking to its router. The
 * router page (#522) lists its own: `onSelectPort` turns the port into a
 * button that opens it in the port inspector, without the router's name.
 */
export function UplinksSection({
  uplinks,
  onSelectPort,
}: {
  uplinks: SiteOverview["uplinks"];
  onSelectPort?: (portId: string) => void;
}) {
  const { t } = useTranslation(["sites", "common"]);
  if (!uplinks.length) return null;
  return (
    <Section title={t("uplinks.title")} right={uplinks.length} className="mb-[18px]">
      <ul className="flex flex-col divide-y divide-foreground/[0.06]">
        {uplinks.map((u) => {
          const Icon = uplinkDashed(u) ? RadioTower : Globe;
          const speed = uplinkSpeed(u);
          return (
            <li key={u.port_id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-[13px]">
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
              {onSelectPort ? (
                <button
                  type="button"
                  onClick={() => onSelectPort(u.port_id)}
                  className="ml-auto font-mono text-xs text-default-500 hover:text-link"
                >
                  {portTag({ number: u.port_number, label: u.port_label, printed_number: u.printed_number, media: u.port_media, unnumbered_index: u.unnumbered_index }, "WAN ")}
                </button>
              ) : (
                <Link to={`/appliances/${u.appliance_id}`} className="ml-auto font-mono text-xs text-default-500 hover:text-link">
                  {u.appliance_name} · {portTag({ number: u.port_number, label: u.port_label, printed_number: u.printed_number, media: u.port_media, unnumbered_index: u.unnumbered_index }, "WAN ")}
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
