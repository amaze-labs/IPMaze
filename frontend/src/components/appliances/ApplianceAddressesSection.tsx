import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";

import { SubnetPlace } from "@/components/common/SubnetPlace";
import type { ApplianceOverview } from "@/api/schemas";
import { Chip } from "@/components/common/Chip";
import { CopyableValue } from "@/components/common/CopyableValue";
import { Section } from "@/components/common/Section";
import { networkLabel } from "@/lib/networks";
import { portName } from "@/lib/ports";

interface Row {
  key: string;
  ip: string;
  network: ApplianceOverview["management_network"];
  gateway: boolean;
  management: boolean;
  port: ApplianceOverview["ports"][number] | null;
}

/** Every address of an appliance that has more than its management one (#624):
 *  the network, whether it is its gateway, the port it is on. An appliance
 *  with the management address alone says it at the top of its page. */
export function ApplianceAddressesSection({ a, onSelectPort }: { a: ApplianceOverview; onSelectPort: (portId: string) => void }) {
  const { t } = useTranslation("appliances");
  if (!a.addresses.length) return null;
  const rows: Row[] = [
    ...(a.management_ip
      ? [{ key: "management", ip: a.management_ip, network: a.management_network, gateway: a.management_gateway, management: true, port: null }]
      : []),
    ...a.addresses.map((x) => ({
      key: `${x.network.id} ${x.ip}`,
      ip: x.ip,
      network: x.network,
      gateway: x.gateway,
      management: false,
      port: a.ports.find((p) => p.id === x.port_id) ?? null,
    })),
  ];
  return (
    <div className="mb-[18px]">
      <Section title={t("form.addresses.title")} right={rows.length}>
        <ul>
          {rows.map((r) => (
            <li
              key={r.key}
              className="flex flex-wrap items-center gap-x-3 gap-y-0.5 border-t border-foreground/[0.06] py-2 text-[13px] first:border-t-0 first:pt-0 last:pb-0"
            >
              <span className="min-w-[9.5rem]">
                <CopyableValue value={r.ip} kind="IP" className="font-mono tabular-nums" wrap />
              </span>
              {r.network && (
                <span className="min-w-0 break-words text-default-500">
                  <Link to={`/networks/${r.network.id}`} className="font-mono hover:text-link">
                    {networkLabel(r.network)}
                  </Link>
                  <SubnetPlace id={r.network.id} />
                  {r.network.description && <> · {r.network.description}</>}
                </span>
              )}
              <span className="ml-auto flex shrink-0 items-center gap-2">
                {r.port && (
                  <button
                    type="button"
                    onClick={() => onSelectPort(r.port!.id)}
                    className="rounded font-mono text-xs text-default-500 hover:text-link focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60"
                  >
                    {portName(r.port, a.kind)}
                  </button>
                )}
                {r.management && (
                  <Chip uppercase tone="muted">
                    {t("form.addresses.management")}
                  </Chip>
                )}
                {r.gateway && (
                  <Chip uppercase tone="appliance">
                    {t("form.addresses.gateway")}
                  </Chip>
                )}
              </span>
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}
