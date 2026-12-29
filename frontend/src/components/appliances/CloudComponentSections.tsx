import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import { SubnetPlace } from "@/components/common/SubnetPlace";
import type { ApplianceOverview, CloudSubnet } from "@/api/schemas";
import { ApplianceAddressesSection } from "@/components/appliances/ApplianceAddressesSection";
import { WayOutChip } from "@/components/appliances/WayOut";
import { CopyableValue } from "@/components/common/CopyableValue";
import { Section } from "@/components/common/Section";
import { networkLabel } from "@/lib/networks";

function SubnetRows({ subnets, wayOut }: { subnets: CloudSubnet[]; wayOut?: boolean }) {
  return (
    <ul>
      {subnets.map((s) => (
        <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-foreground/[0.06] py-2 text-[13px] first:border-t-0 first:pt-0 last:pb-0">
          <Link to={`/networks/${s.id}`} className="font-mono hover:text-link">
            {networkLabel(s)}
            <SubnetPlace id={s.id} siteShown />
          </Link>
          {s.description && <span className="min-w-0 break-words text-default-500">{s.description}</span>}
          {wayOut && (
            <span className="ml-auto">
              <WayOutChip wayOut={s.way_out} none={s.no_way_out} />
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

export function CloudWayOutSection({ a }: { a: ApplianceOverview }) {
  const { t } = useTranslation("appliances");
  return (
    <div className="mb-[18px]">
      <Section title={t("cloud.subnetsThrough")} right={a.way_out_of.length}>
        <SubnetRows subnets={a.way_out_of} />
        {a.way_out_of.length === 0 && <p className="text-[13px] text-default-400">{t("detail.none")}</p>}
      </Section>
    </div>
  );
}

/** What a component a provider runs holds (#717): no ports, only the fields
 *  its kind has. */
export function CloudComponentSections({ a }: { a: ApplianceOverview }) {
  const { t } = useTranslation("appliances");
  const gateway = a.kind === "igw" || a.kind === "natgw";
  const hasPublic = a.kind === "natgw" || a.kind === "vpngw" || a.kind === "lb";
  return (
    <>
      {a.kind === "vnet" && (
        <>
          {!!a.ranges?.length && (
            <div className="mb-[18px]">
              <Section title={t("cloud.ranges")} right={a.ranges.length}>
                <div className="flex flex-wrap gap-x-5 gap-y-1">
                  {a.ranges.map((r) => (
                    <CopyableValue key={r} value={r} className="font-mono text-[13px]" />
                  ))}
                </div>
              </Section>
            </div>
          )}
          <div className="mb-[18px]">
            <Section title={t("cloud.subnets")} right={a.subnets.length}>
              <SubnetRows subnets={a.subnets} wayOut />
              {a.subnets.length === 0 && <p className="text-[13px] text-default-400">{t("cloud.noSubnets")}</p>}
            </Section>
          </div>
        </>
      )}

      {a.cloud_network && (
        <p className="mb-[18px] text-[13.5px] text-default-600">
          {t("cloud.virtualNetwork")}:{" "}
          <Link to={`/appliances/${a.cloud_network.id}`} className="font-mono hover:text-link">
            {a.cloud_network.name}
          </Link>
        </p>
      )}

      {/* No port to open: a component has none. */}
      <ApplianceAddressesSection a={a} onSelectPort={() => {}} />

      {hasPublic && (
        <div className="mb-[18px]">
          <Section title={t("cloud.publicAddresses")} right={a.public_addresses.length}>
            <div className="flex flex-wrap gap-x-5 gap-y-1">
              {a.public_addresses.map((r) => (
                <CopyableValue key={r.id} value={r.address} className="font-mono text-[13px]" />
              ))}
            </div>
            {a.public_addresses.length === 0 && <p className="text-[13px] text-default-400">{t("cloud.noneRecorded")}</p>}
          </Section>
        </div>
      )}

      {(gateway || a.way_out_of.length > 0) && <CloudWayOutSection a={a} />}

      {a.tunnels.length > 0 && (
        <div className="mb-[18px]">
          <Section title={t("cloud.tunnels")} right={a.tunnels.length}>
            <ul>
              {a.tunnels.map((x) => (
                <li key={x.vpn_id} className="flex flex-wrap items-center gap-x-3 border-t border-foreground/[0.06] py-2 text-[13px] first:border-t-0 first:pt-0 last:pb-0">
                  <Link to={`/sites/${x.site_id}`} className="hover:text-link">
                    {x.site_name}
                  </Link>
                  <span className="ml-auto font-mono text-default-500">
                    {x.local_ip} ↔ {x.peer_ip}
                  </span>
                </li>
              ))}
            </ul>
          </Section>
        </div>
      )}
    </>
  );
}
