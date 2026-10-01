import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { format, formatDistanceToNow } from "date-fns";
import { ArrowLeft, ArrowRight, Boxes, MapPin, Pencil, Tag, Trash2 } from "lucide-react";

import type { HostOverview, Label } from "@/api/schemas";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { UuidChip } from "@/components/common/UuidChip";
import { KindIcon } from "@/components/hosts/parts/HostBits";
import { Button } from "@/components/ui/Button";
import { labelColor } from "@/lib/labelColor";
import { labelStats } from "@/lib/labelStats";
import { plural } from "@/lib/utils";
import { LabelBadge } from "../LabelBadge";

export interface LabelDetailPaneProps {
  label: Label | undefined;
  notFound: boolean;
  rows: HostOverview[];
  siteName: (id: string) => string | undefined;
  /** For the empty state: how many labels, on how many hosts. */
  labelCount: number;
  canWrite: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onBack: () => void;
}

const eyebrow = "text-[10px] font-medium uppercase tracking-[0.18em] text-default-400";

function When({ label, iso }: { label: string; iso: string }) {
  const d = new Date(iso);
  return (
    <span>
      {label}{" "}
      <span className="text-default-500" title={format(d, "PPpp")}>
        {formatDistanceToNow(d, { addSuffix: true })}
      </span>
    </span>
  );
}

function Tile({ title, value, sub }: { title: string; value: ReactNode; sub: ReactNode }) {
  return (
    <div className="min-w-0 rounded-[18px] border border-foreground/[0.06] bg-content1/60 px-4 py-3.5">
      <p className={eyebrow}>{title}</p>
      <p className="mt-1.5 font-mono text-2xl font-medium tabular-nums">{value}</p>
      <p className="mt-0.5 truncate text-xs text-default-400">{sub}</p>
    </div>
  );
}

function Section({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="border-b border-foreground/[0.06] px-4 py-5 sm:px-6">
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className={eyebrow}>{title}</h2>
        {hint && <div className="ml-auto flex items-center gap-3 text-xs text-default-400">{hint}</div>}
      </div>
      {children}
    </section>
  );
}

/** The selected label, answer-first: who carries it, where, and with what. */
export default function LabelDetailPane(p: LabelDetailPaneProps) {
  if (!p.label) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-24 text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-foreground/[0.08] bg-content1 text-primary-300">
          <Tag size={22} aria-hidden />
        </div>
        <p className="mt-2 text-lg font-semibold">{p.notFound ? "Label not found" : "Select a label"}</p>
        <p className="text-sm text-default-400">
          {p.notFound
            ? "It may have been deleted, or it is outside the current scope."
            : `${plural(p.labelCount, "label")} on ${plural(p.rows.length, "host")}`}
        </p>
      </div>
    );
  }

  const label = p.label;
  const s = labelStats(label.id, p.rows);
  const n = s.hosts.length;
  const share = p.rows.length ? Math.round((n / p.rows.length) * 100) : 0;
  const siteLabel = (id: string | null) => (id ? (p.siteName(id) ?? "—") : "No site");

  // Site → cluster → hosts, both levels by size then name.
  const tree = new Map<string | null, Map<string | null, HostOverview[]>>();
  for (const h of s.hosts) {
    const bySite = tree.get(h.site_id) ?? new Map<string | null, HostOverview[]>();
    tree.set(h.site_id, bySite);
    const key = h.cluster?.id ?? null;
    bySite.set(key, [...(bySite.get(key) ?? []), h]);
  }
  const clusterName = new Map(s.clusters.map(([id, name]) => [id, name]));
  const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <header className="flex flex-wrap items-start gap-4 border-b border-foreground/[0.06] px-4 pb-4 pt-5 sm:px-6">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <button type="button" onClick={p.onBack} aria-label="Back to the labels" className="text-default-400 hover:text-foreground md:hidden">
              <ArrowLeft size={20} />
            </button>
            <LabelBadge id={label.id} name={label.name} size="lg" />
          </div>
          <p className="mt-2 text-sm text-default-500">{label.description || <span className="text-default-400">No description</span>}</p>
        </div>
        <div className="flex gap-2 max-sm:w-full">
          <ReadOnlyTooltip show={!p.canWrite}>
            <Button variant="outline" size="sm" startContent={<Pencil size={13} />} isDisabled={!p.canWrite} onPress={p.onEdit}>
              Edit
            </Button>
          </ReadOnlyTooltip>
          <ReadOnlyTooltip show={!p.canWrite}>
            <Button variant="danger-soft" size="sm" startContent={<Trash2 size={13} />} isDisabled={!p.canWrite} onPress={p.onDelete}>
              Delete
            </Button>
          </ReadOnlyTooltip>
        </div>
      </header>

      <div className="grid grid-cols-2 gap-3 border-b border-foreground/[0.06] px-4 py-4 sm:px-6 xl:grid-cols-4">
        <Tile title="Hosts" value={n} sub={`${share}% of all hosts`} />
        <Tile
          title="Physical · VMs"
          value={`${s.physical} · ${s.virtual}`}
          sub={n === 0 ? "—" : s.virtual === 0 ? "bare metal only" : s.physical === 0 ? "VMs only" : "mixed"}
        />
        <Tile title="Sites" value={s.sites.filter(([id]) => id).length} sub={s.sites.map(([id]) => siteLabel(id)).join(", ") || "—"} />
        <Tile title="Clusters" value={s.clusters.length} sub={s.clusters.map(([, name]) => name).join(", ") || "none"} />
      </div>

      <Section
        title="Hosts carrying it"
        hint={
          n > 0 && (
            <>
              <span>by site, then cluster</span>
              <Link to={`/hosts?label=${label.id}`} className="inline-flex items-center gap-1 font-medium text-primary-300 hover:underline">
                Open in Hosts <ArrowRight size={12} aria-hidden />
              </Link>
            </>
          )
        }
      >
        {n === 0 ? (
          <p className="rounded-2xl border border-dashed border-foreground/[0.1] px-4 py-3 text-[13px] text-default-400">
            Not on any host yet. Tick it in a host&apos;s editor, or delete it if it is no longer used.
          </p>
        ) : (
          <div className="overflow-hidden rounded-2xl border border-foreground/[0.06]">
            {[...tree]
              .sort((a, b) => [...b[1].values()].flat().length - [...a[1].values()].flat().length)
              .map(([siteId, byCluster]) => (
                <div key={siteId ?? "none"}>
                  <div className="flex items-center gap-2 border-t border-foreground/[0.06] bg-foreground/[0.02] px-3.5 py-2 text-[13px] font-semibold first:border-t-0">
                    <MapPin size={13} className="text-default-400" aria-hidden />
                    {siteLabel(siteId)}
                    <span className="ml-auto font-mono text-[11.5px] font-normal text-default-400">
                      {plural([...byCluster.values()].flat().length, "host")}
                    </span>
                  </div>
                  {[...byCluster]
                    .sort((a, b) => (a[0] === null ? 1 : b[0] === null ? -1 : b[1].length - a[1].length))
                    .map(([clusterId, hosts]) => (
                      <div key={clusterId ?? "none"}>
                        <div className="flex items-center gap-2 border-t border-foreground/[0.06] py-2 pl-7 pr-3.5 text-[13px] text-default-500">
                          <Boxes size={13} className="text-default-400" aria-hidden />
                          {clusterId ? <span className="font-mono">{clusterName.get(clusterId)}</span> : <span className="text-default-400">no cluster</span>}
                          <span className="ml-auto font-mono text-[11.5px] text-default-400">{hosts.length}</span>
                        </div>
                        {[...hosts]
                          .sort((a, b) => natural(a.hostname, b.hostname))
                          .map((h) => (
                            <div key={h.id} className="flex min-h-[38px] items-center gap-2.5 border-t border-foreground/[0.06] py-1.5 pl-12 pr-3.5 text-[13px]">
                              <KindIcon kind={h.kind} size={13} />
                              <Link to={`/hosts/${h.id}`} className="min-w-0 truncate font-mono hover:text-primary-300">
                                {h.hostname}
                              </Link>
                              <span className="ml-auto flex flex-wrap justify-end gap-1">
                                {h.labels
                                  .filter((l) => l.id !== label.id)
                                  .map((l) => (
                                    <LabelBadge key={l.id} id={l.id} name={l.name} size="sm" />
                                  ))}
                              </span>
                            </div>
                          ))}
                      </div>
                    ))}
                </div>
              ))}
          </div>
        )}
      </Section>

      {n > 0 && (
        <Section title="Often together with" hint={<span>share of these {plural(n, "host")}</span>}>
          {s.together.length === 0 ? (
            <p className="text-[13px] text-default-400">Never combined with another label.</p>
          ) : (
            <div className="flex flex-col gap-2">
              {s.together.map(([id, name, count]) => (
                <div key={id} className="grid grid-cols-[minmax(0,150px)_minmax(0,1fr)_64px] items-center gap-3">
                  <Link to={`/labels/${id}`} className="min-w-0">
                    <LabelBadge id={id} name={name} />
                  </Link>
                  <span className="h-1.5 overflow-hidden rounded-full bg-foreground/[0.05]">
                    <span className="block h-full rounded-full" style={{ width: `${(count / n) * 100}%`, backgroundColor: labelColor(id).color }} />
                  </span>
                  <span className="text-right font-mono text-xs tabular-nums text-default-400">
                    {count} of {n}
                  </span>
                </div>
              ))}
            </div>
          )}
        </Section>
      )}

      <footer className="flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-4 text-[11.5px] text-default-400 sm:px-6">
        <UuidChip value={label.id} truncate={false} />
        <When label="Created" iso={label.created_at} />
        <When label="Updated" iso={label.updated_at} />
      </footer>
    </div>
  );
}
