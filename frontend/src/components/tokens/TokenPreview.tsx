import type { ReactNode } from "react";
import { keepPreviousData, useQueries } from "@tanstack/react-query";
import { Eye } from "lucide-react";
import { useTranslation } from "react-i18next";

import { previewTokenLimits } from "@/api/endpoints/tokenLimits";
import type { SiteLimit } from "@/api/schemas";
import { useTenant } from "@/auth/TenantContext";
import { AliasValue, MarkLegend, PropertyMark } from "@/components/tokens/levels";
import { ModalSection } from "@/components/ui/Modal";
import { limitKey } from "@/lib/siteLimit";
import { hasArea, levelOf, propertiesOf, type Catalogue, type Choice } from "@/lib/tokenLimits";

const AREAS = ["hosts", "interfaces", "networks", "sites", "wifis"] as const;
type PreviewArea = (typeof AREAS)[number];

const mono = (v: unknown) => <span className="font-mono">{String(v)}</span>;
const pair = (separator: string, ...values: unknown[]) => mono(values.filter((v) => v != null).join(separator));

// The fields an answer names otherwise than the property they come from.
const PROPERTY: Record<string, string> = { "hosts.label_ids": "hosts.labels", "sites.public_addresses": "lines.public_addresses" };

/** The first record of each kind, as the server would send it to this token:
 *  what is withheld is what the answer says is (`_withheld`). For a token that
 *  can write, each field also says whether it changes it. */
export function TokenPreview({ catalogue, choice, sites = null, tenant }: {
  catalogue: Catalogue;
  choice: Choice;
  /** What a workspace's token is kept to, null = every site (#742). */
  sites?: SiteLimit | null;
  tenant?: string;
}) {
  const { t } = useTranslation("tokenLimits");
  const { activeTenantId, hasPersonal } = useTenant();
  // An account with no workspace (#735) has no record to show.
  const scoped = !!tenant || activeTenantId !== null || hasPersonal;
  const queries = useQueries({
    queries: AREAS.map((area) => ({
      queryKey: ["token-limits", "preview", tenant ?? "active", area, JSON.stringify(choice), limitKey(sites)],
      queryFn: () => previewTokenLimits(choice, area, sites, tenant),
      enabled: scoped && hasArea(choice, area),
      placeholderData: keepPreviousData,
      gcTime: 60_000,
    })),
  });
  const data = Object.fromEntries(AREAS.map((a, i) => [a, queries[i].data])) as Record<
    PreviewArea,
    Record<string, unknown> | null | undefined
  >;

  const properties = new Map(propertiesOf(catalogue).map((p) => [`${p.area}.${p.key}`, p]));

  /** One field: its value, "withheld", or nothing when none is recorded. */
  const row = (area: PreviewArea, field: string, label: string, show: (v: unknown) => ReactNode = String) => {
    const record = data[area];
    if (!record || !hasArea(choice, area)) return null;
    const withheld = Array.isArray(record._withheld) && record._withheld.includes(field);
    const value = record[field];
    const name = `${area}.${field}`;
    const property = catalogue.readOnly ? undefined : properties.get(PROPERTY[name] ?? name);
    if (!withheld && (value == null || value === "" || (Array.isArray(value) && value.length === 0))) return null;
    return (
      <div key={`${area}.${field}`} className="flex min-w-0 items-center justify-between gap-3 text-xs">
        <dt className="flex shrink-0 items-center gap-2 text-default-500">
          {property && <PropertyMark choice={choice} property={property} />}
          {label}
        </dt>
        <dd className="flex min-w-0">
          {withheld ? (
            <span className="rounded-md border border-foreground/[0.08] bg-[repeating-linear-gradient(135deg,transparent_0_3px,color-mix(in_oklab,currentColor_12%,transparent)_3px_5px)] px-1.5 text-[11px] text-default-500">
              {t("preview.withheld")}
            </span>
          ) : levelOf(choice, { area, key: field }) === "alias" ? (
            <AliasValue>{show(value)}</AliasValue>
          ) : (
            <span className="min-w-0 truncate">{show(value)}</span>
          )}
        </dd>
      </div>
    );
  };

  const cards: { area: PreviewArea; rows: ReactNode[] }[] = [
    {
      area: "hosts",
      rows: [
        row("hosts", "hostname", t("preview.fields.name")),
        row("interfaces", "ip", t("preview.fields.address"), mono),
        row("interfaces", "mac", t("preview.fields.mac"), mono),
        row("hosts", "label_ids", t("areas.groups"), (v) => t("preview.labels", { count: (v as string[]).length })),
        row("hosts", "description", t("preview.fields.description")),
      ],
    },
    {
      area: "networks",
      rows: [
        row("networks", "subnet", t("preview.fields.subnet"), mono),
        row("networks", "vlan", t("preview.fields.vlan"), mono),
        row("networks", "gateway", t("preview.fields.gateway"), mono),
        row("networks", "dhcp_start", t("preview.fields.dhcp"), (v) => pair(" – ", v, data.networks?.dhcp_end)),
        row("networks", "description", t("preview.fields.description")),
      ],
    },
    {
      area: "sites",
      rows: [
        row("sites", "name", t("preview.fields.name")),
        row("sites", "latitude", t("preview.fields.position"), (v) => pair(", ", v, data.sites?.longitude)),
        row("sites", "public_addresses", t("preview.fields.publicIp"), (v) => pair(", ", ...(v as string[]))),
        row("sites", "description", t("preview.fields.description")),
      ],
    },
    {
      area: "wifis",
      rows: [
        row("wifis", "ssid", t("preview.fields.ssid")),
        row("wifis", "password", t("preview.fields.password"), mono),
        row("wifis", "security", t("preview.fields.security")),
        row("wifis", "band", t("preview.fields.band")),
      ],
    },
  ];

  if (!scoped) return null;
  return (
    <ModalSection icon={Eye} title={t("preview.title")}>
      {!catalogue.readOnly && <MarkLegend />}
      {queries.some((q) => q.isError) && <p className="text-[11px] text-danger">{t("preview.failed")}</p>}
      <div className="space-y-2.5">
        {cards.map(({ area, rows }) => {
          const on = hasArea(choice, area);
          return (
            <div key={area} className="rounded-2xl border border-foreground/[0.08] bg-content1 px-3.5 py-3">
              <p className="flex items-baseline justify-between gap-3 text-xs font-medium">
                {t(`areas.${area}`)}
                {(!on || data[area] === null) && (
                  <span className="font-normal text-default-400">{t(on ? "preview.noRecord" : "modes.noAccess")}</span>
                )}
              </p>
              {on && data[area] && <dl className="mt-2 space-y-1.5">{rows}</dl>}
            </div>
          );
        })}
      </div>
    </ModalSection>
  );
}
