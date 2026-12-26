import { Link } from "react-router-dom";
import { Pencil, Trash2, X } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import type { HostOverview } from "@/api/schemas";
import { ClusterChip } from "@/components/common/ClusterChip";
import { eyebrow, section } from "@/components/common/Section";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { KindIcon } from "@/components/hosts/parts/HostBits";
import { MentionsSection } from "@/components/pages/MentionsSection";
import { Button } from "@/components/ui/Button";
import type { ClusterFacts } from "@/lib/clusterBoard";
import { currentNodeId } from "@/lib/hostTree";
import i18n from "@/i18n";
import { firstIp, Swatch } from "./ClusterBoard";

const kindMix = (members: HostOverview[]) => {
  const physical = members.filter((m) => m.kind === "physical").length;
  const vms = members.length - physical;
  return [physical && i18n.t("clusters:inspector.physical", { count: physical }), vms && i18n.t("common:counts.vms", { count: vms })].filter(Boolean).join(" · ") || i18n.t("clusters:inspector.noMembers");
};

function Stat({ n, label, className }: { n: number; label: string; className?: string }) {
  return (
    <div className="rounded-[14px] border border-foreground/[0.06] px-2.5 py-2">
      <b className={`block font-mono text-lg font-semibold ${className ?? ""}`}>{n || "—"}</b>
      <span className="text-[11px] text-default-400">{label}</span>
    </div>
  );
}

/** The selected cluster: its counts, members, VIPs and the write actions. */
export function ClusterInspector({
  f,
  hostname,
  siteName,
  href,
  canWrite,
  onEdit,
  onDelete,
  onClose,
}: {
  f: ClusterFacts;
  hostname: (id: string) => string | undefined;
  siteName: (id: string) => string | undefined;
  /** A cluster's route, with the site scope kept. */
  href: (id: string) => string;
  canWrite: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation(["clusters", "common"]);
  const where = (m: HostOverview) => {
    if (m.kind === "physical") return m.site_id ? siteName(m.site_id) : null;
    if (m.parent_host_ids.length === 0) return t("inspector.notPlaced");
    const node = currentNodeId(m);
    return node ? t("inspector.onNode", { node: hostname(node) ?? "—" }) : t("inspector.nodeUnknown");
  };
  return (
    <aside
      aria-label={t("inspector.label", { name: f.cluster.name })}
      className={`${section} order-first flex min-w-0 flex-col gap-4 p-[18px] xl:sticky xl:top-6 xl:order-none`}
    >
      <div>
        <div className="flex items-center gap-2.5">
          <Swatch id={f.cluster.id} className="h-3 w-3" />
          <h2 className="min-w-0 truncate font-mono text-[22px] font-semibold">{f.cluster.name}</h2>
          <Button size="sm" variant="ghost" isIconOnly aria-label={t("common:actions.close")} className="ml-auto text-default-400" onPress={onClose}>
            <X size={15} />
          </Button>
        </div>
        {f.cluster.description && <p className="mt-1 text-[13px] text-default-500">{f.cluster.description}</p>}
      </div>

      <div className="grid grid-cols-3 gap-2">
        <Stat n={f.members.length} label={t("inspector.members")} />
        <Stat n={f.guests.length + f.appliances.length} label={t("inspector.guests")} />
        <Stat n={f.vips.length} label={t("common:entities.vips")} className="text-vip-fg" />
      </div>

      {f.runsOn.length > 0 && (
        <p className="text-[12.5px] text-default-500">
          <Trans
            t={t}
            i18nKey="inspector.runsOn"
            components={{
              chips: (
                <span>
                  {f.runsOn.map((c) => (
                    <Link key={c.id} to={href(c.id)} className="mr-1 inline-block align-middle">
                      <ClusterChip cluster={c} />
                    </Link>
                  ))}
                </span>
              ),
            }}
          />
        </p>
      )}

      <section>
        <div className="mb-1 flex items-center gap-2">
          <h3 className={eyebrow}>{t("inspector.membersTitle")}</h3>
          <span className="ml-auto text-xs text-default-400">{kindMix(f.members)}</span>
        </div>
        {f.members.map((m) => (
          <Link
            key={m.id}
            to={`/hosts/${m.id}`}
            className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 border-t border-foreground/[0.06] py-2 text-[12.5px] first-of-type:border-t-0 hover:text-link"
          >
            {/* Icon and name stay together; what follows wraps under them
                rather than cutting the name — it truncates only when it
                alone is wider than the panel. */}
            <span className="flex min-w-0 items-center gap-2.5">
              <KindIcon kind={m.kind} size={14} className="shrink-0 text-default-400" />
              <span className="min-w-0 truncate font-mono" title={m.hostname}>
                {m.hostname}
              </span>
            </span>
            <span className="shrink-0 text-[11.5px] text-default-400">{where(m)}</span>
            <span className="ml-auto shrink-0 font-mono text-[11.5px] text-default-400">{firstIp(m)}</span>
          </Link>
        ))}
        {f.members.length === 0 && <p className="py-2 text-[12.5px] text-default-400">{t("inspector.noHosts")}</p>}
      </section>

      <section>
        <div className="mb-1 flex items-center gap-2">
          <h3 className={eyebrow}>{t("common:entities.vips")}</h3>
          <span className="ml-auto font-mono text-xs text-default-400">{f.vips.length}</span>
        </div>
        {f.vips.map((v) => (
          <Link
            key={v.id}
            to={`/vips/${v.id}`}
            className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 border-t border-foreground/[0.06] py-2 text-[12.5px] first-of-type:border-t-0 hover:text-link"
          >
            <span className="shrink-0 font-mono text-[13px] font-medium text-vip-fg">{v.ip}</span>
            <span className="min-w-0 truncate font-mono text-default-500" title={v.hostname ?? undefined}>
              {v.hostname}
            </span>
          </Link>
        ))}
        {f.vips.length === 0 && <p className="py-2 text-[12.5px] text-default-400">{t("inspector.noVips")}</p>}
      </section>

      <MentionsSection plain link={{ kind: "cluster", id: f.cluster.id }} />

      <div className="flex gap-2">
        <ReadOnlyTooltip show={!canWrite}>
          <Button variant="outline" size="sm" startContent={<Pencil size={13} />} isDisabled={!canWrite} onPress={onEdit}>
            {t("common:actions.edit")}
          </Button>
        </ReadOnlyTooltip>
        <ReadOnlyTooltip show={!canWrite}>
          <Button variant="danger-soft" size="sm" startContent={<Trash2 size={13} />} isDisabled={!canWrite} onPress={onDelete}>
            {t("common:actions.delete")}
          </Button>
        </ReadOnlyTooltip>
      </div>
    </aside>
  );
}
