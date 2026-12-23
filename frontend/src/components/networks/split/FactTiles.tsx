import { Trans, useTranslation } from "react-i18next";

import type { Network, NetworkAddress, NetworkUsage } from "@/api/schemas";
import { FactTile } from "@/components/common/FactTile";
import { locale } from "@/i18n";

export interface FactTilesProps {
  network: Network;
  /** The address row with `gateway === true`, if the gateway is set. */
  gatewayRow?: NetworkAddress;
  usage?: NetworkUsage;
}

const firstThreeOctets = (ip: string) => {
  const parts = ip.split(".");
  return parts.length === 4 ? parts.slice(0, 3).join(".") : null;
};

/** `a` then `b`, with `b` shortened to its last octet when both share the
 *  first three: `10.10.10.53 · .54`. Anything else stays whole. */
function shorten(first: string, other: string): string {
  const p = firstThreeOctets(first);
  return p !== null && firstThreeOctets(other) === p ? "." + other.split(".")[3] : other;
}

export default function FactTiles({ network, gatewayRow, usage }: FactTilesProps) {
  const { t } = useTranslation(["networks", "common"]);
  const dns = network.dhcp_dns ?? [];
  const dnsValue = dns.length ? dns.map((d, i) => (i === 0 ? d : shorten(dns[0], d))).join(" · ") : "—";
  const hasPool = !!(network.dhcp_start && network.dhcp_end);

  return (
    // Four across only when the PANE is wide enough (container query): at
    // 1280px the list pane and the sidebar leave each tile ~110px.
    <div className="@container">
      <div className="grid grid-cols-2 @3xl:grid-cols-4 gap-3">
        <FactTile
          label={t("common:fields.gateway")}
          subClassName="flex items-center gap-1.5"
          empty={network.gateway ? undefined : t("facts.notSet")}
          sub={
            network.gateway ? (
              <>
                <span className="truncate" title={gatewayRow?.hostname ?? undefined}>
                  {gatewayRow?.hostname ?? t("facts.noOwner")}
                </span>
                {gatewayRow?.kind === "vip" && (
                  <span className="shrink-0 rounded-md border border-foreground/[0.08] bg-content2 px-1.5 text-[11px] leading-[17px] text-default-400">
                    CARP
                  </span>
                )}
              </>
            ) : undefined
          }
        >
          {network.gateway}
        </FactTile>
        {/* Tagged/untagged is not stored: the VLAN tile shows the number only,
            and a network without one says "none" (it may well be tagged). */}
        <FactTile label={t("common:fields.vlan")} empty={network.vlan == null ? t("common:states.none") : undefined}>
          {network.vlan}
        </FactTile>
        <FactTile
          label={t("form.dhcp")}
          title={hasPool ? `${network.dhcp_start} – ${network.dhcp_end}` : undefined}
          // DHCP interfaces with no pool: it is only not recorded.
          empty={hasPool ? undefined : t(usage && usage.dhcp_clients + usage.dhcp_reserved > 0 ? "facts.noPool" : "facts.allStatic")}
          sub={
            hasPool ? (
              <span className="truncate">
                {usage && (
                  <Trans
                    t={t}
                    i18nKey="facts.pool"
                    values={{
                      pool: usage.dhcp_pool.toLocaleString(locale()),
                      leased: usage.dhcp_clients.toLocaleString(locale()),
                    }}
                    components={{ mono: <span className="font-mono tabular-nums" /> }}
                  />
                )}
              </span>
            ) : undefined
          }
        >
          {hasPool ? `${network.dhcp_start} – ${shorten(network.dhcp_start!, network.dhcp_end!)}` : null}
        </FactTile>
        <FactTile
          label={t("facts.dns")}
          title={dns.length ? dns.join(", ") : undefined}
          sub={dns.length ? t("facts.resolvers", { count: dns.length }) : t("facts.notSet")}
        >
          {dnsValue}
        </FactTile>
      </div>
    </div>
  );
}
