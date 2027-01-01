import type { ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import type { HostOverview } from "@/api/schemas";
import { ApplianceKindIcon } from "@/components/appliances/parts";
import { Chip } from "@/components/common/Chip";
import { eyebrow, Section } from "@/components/common/Section";
import { currentNodeId, nodesHidden } from "@/lib/hostTree";
import { HostAddresses } from "@/components/hosts/parts/HostAddresses";
import { HiddenEnd } from "@/components/common/HiddenEnd";
import {
  ClusterRefChip,
  KindIcon,
  LabelChips,
  eligibleNodes,
  guestsOf,
  useHostHref,
  type HostsById,
} from "@/components/hosts/parts/HostBits";

const linkCls =
  "hover:text-link transition-colors underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50 rounded-sm";

/** A host as a rounded chip linking to its detail, with an optional note. */
export function HostChip({ host, href, note }: { host: HostOverview; href: string; note?: ReactNode }) {
  return (
    <Link
      to={href}
      className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full border border-foreground/[0.08] bg-content1 hover:border-foreground/20 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50"
    >
      <KindIcon kind={host.kind} size={12} />
      <span className="font-mono text-xs text-foreground">{host.hostname}</span>
      {note}
    </Link>
  );
}

const noteCls = "font-mono tabular-nums text-[11px] text-default-400";

/** The node a VM runs on right now: a success dot and the word, neutral —
 *  the accent is for selection and links. */
export function CurrentMark() {
  const { t } = useTranslation("hosts");
  return (
    <span className="inline-flex items-center gap-1 text-[10px] text-default-500">
      <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden />
      {t("detail.placement.current")}
    </span>
  );
}

/** `HA 3`: a VM eligible on several nodes, as the hosts list says it. */
export function HaChip({ n, unknown = false }: { n: number; unknown?: boolean }) {
  const { t } = useTranslation("hosts");
  return (
    <Chip
      mono
      tone={unknown ? "warning" : "muted"}
      title={unknown ? t("detail.placement.haUnknownTitle", { n }) : t("detail.placement.haTitle", { n })}
    >
      {t("bits.runsOn.ha", { n })}
    </Chip>
  );
}

/** Physical: the VMs known to run here, then those that can fail over here. */
function RunsOnThisNode({ row, hostsById }: { row: HostOverview; hostsById: HostsById }) {
  const { t } = useTranslation("hosts");
  const href = useHostHref();
  const { current, eligible } = guestsOf(row, hostsById);
  // The virtual appliances that may run here (#584), with the VMs.
  if (current.length === 0 && eligible.length === 0 && row.appliances.length === 0) return null;
  const here = row.appliances.filter((a) => a.current);
  const elsewhere = row.appliances.filter((a) => !a.current);

  return (
    <Section title={t("detail.placement.runsOnThisNode")} right={current.length + here.length}>
      {current.length === 0 && here.length === 0 ? (
        <p className="text-[13px] text-default-400">{t("detail.placement.noVm")}</p>
      ) : (
        <ul>
          {current.map((vm) => (
            <li
              key={vm.id}
              className="grid grid-cols-1 items-center gap-x-4 gap-y-1 border-t border-foreground/[0.06] py-2 first:border-t-0 first:pt-0 md:grid-cols-[minmax(0,1fr)_20rem]"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <KindIcon kind={vm.kind} size={13} />
                <Link to={href(vm.id)} className={`font-mono text-[13px] font-medium text-foreground ${linkCls}`}>
                  {vm.hostname}
                </Link>
                {vm.cluster && <ClusterRefChip cluster={vm.cluster} />}
                {vm.parent_host_ids.length > 1 && <HaChip n={vm.parent_host_ids.length} />}
                <LabelChips labels={vm.labels} max={3} />
              </div>
              <HostAddresses row={vm} compact />
            </li>
          ))}
          {here.map((a) => (
            <li key={a.id} className="flex items-center gap-1.5 border-t border-foreground/[0.06] py-2 first:border-t-0 first:pt-0">
              <ApplianceKindIcon kind={a.kind} size={13} />
              <Link to={`/appliances/${a.id}`} className={`font-mono text-[13px] font-medium text-foreground ${linkCls}`}>
                {a.name}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {(eligible.length > 0 || elsewhere.length > 0) && (
        <div className="mt-3 border-t border-foreground/[0.06] pt-3">
          <div className="mb-2 flex items-center gap-2">
            <h3 className={eyebrow}>{t("detail.placement.canFailOver")}</h3>
            <span className="ml-auto text-xs text-default-400">{eligible.length + elsewhere.length}</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {eligible.map((vm) => (
              <HostChip
                key={vm.id}
                host={vm}
                href={href(vm.id)}
                note={
                  <span className={noteCls}>
                    {vm.parent_host_id
                      ? t("detail.placement.onNode", {
                          node: hostsById.get(vm.parent_host_id)?.hostname ?? t("detail.placement.anotherNode"),
                        })
                      : t("detail.placement.nodeUnknown")}
                  </span>
                }
              />
            ))}
            {elsewhere.map((a) => (
              <Link
                key={a.id}
                to={`/appliances/${a.id}`}
                className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full border border-foreground/[0.08] bg-content1 hover:border-foreground/20 transition-colors"
              >
                <ApplianceKindIcon kind={a.kind} size={12} />
                <span className="font-mono text-xs text-foreground">{a.name}</span>
              </Link>
            ))}
          </div>
        </div>
      )}
    </Section>
  );
}

/** VM: the eligible nodes, the current one marked. Where it runs is said in
 *  the answer box; this is the chips. Never a guessed primary (#133): a VM
 *  with one eligible node can only be there, so that one is current. */
function Placement({ row, hostsById }: { row: HostOverview; hostsById: HostsById }) {
  const { t } = useTranslation("hosts");
  const href = useHostHref();
  const n = row.parent_host_ids.length;
  if (n === 0) return null;
  const nodes = eligibleNodes(row, hostsById);
  const currentId = currentNodeId(row);
  const derived = row.derived_cluster && row.derived_cluster.id !== row.cluster?.id ? row.derived_cluster : null;

  return (
    <Section title={t("detail.placement.title")} right={n}>
      <div className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {nodes.map((node) => (
            <HostChip
              key={node.id}
              host={node}
              href={href(node.id)}
              note={node.id === currentId && n > 1 ? <CurrentMark /> : undefined}
            />
          ))}
          {nodesHidden(row) ? <HiddenEnd className="text-xs" /> : n > 1 && <HaChip n={n} unknown={currentId === null} />}
          {derived && (
            <span className="inline-flex items-center gap-1.5 text-xs text-default-400">
              <Trans
                t={t}
                i18nKey="detail.placement.nodesOf"
                count={n}
                components={{ chip: <ClusterRefChip cluster={derived} derived /> }}
              />
            </span>
          )}
        </div>
        {n > 1 && currentId === null && (
          <p className="text-[11.5px] text-default-400">{t("detail.placement.eligibleNote")}</p>
        )}
      </div>
    </Section>
  );
}

/** Placeholder while the full overview list (guests, node names) loads. */
function PlacementSkeleton({ title }: { title: string }) {
  const { t } = useTranslation("hosts");
  return (
    <Section title={title}>
      <div className="flex flex-col gap-2.5" aria-busy="true">
        <div className="flex gap-1.5">
          <div className="h-7 w-28 rounded-full bg-content2/60 animate-pulse" />
          <div className="h-7 w-28 rounded-full bg-content2/60 animate-pulse" />
        </div>
        <span className="sr-only">{t("detail.placement.loading")}</span>
      </div>
    </Section>
  );
}

/** §3.6 item 4, by kind. Omitted when there is nothing to place.
 *  `peersKnown`: `hostsById` holds the full overview list; until then a
 *  section that needs other hosts shows a skeleton, never an empty answer. */
export function HostPlacementSection({
  row,
  hostsById,
  peersKnown,
}: {
  row: HostOverview;
  hostsById: HostsById;
  peersKnown: boolean;
}) {
  const { t } = useTranslation("hosts");
  const isVm = row.kind === "virtual";
  const needsPeers = isVm ? row.parent_host_ids.length > 0 : row.guest_ids.length > 0;
  if (needsPeers && !peersKnown) return <PlacementSkeleton title={isVm ? t("detail.placement.title") : t("detail.placement.runsOnThisNode")} />;
  return isVm ? (
    <Placement row={row} hostsById={hostsById} />
  ) : (
    <RunsOnThisNode row={row} hostsById={hostsById} />
  );
}
