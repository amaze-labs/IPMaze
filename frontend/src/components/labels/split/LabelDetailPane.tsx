import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, ArrowRight, Boxes, Download, MapPin, Pencil, Tag, Trash2 } from "lucide-react";

import { formatApiError } from "@/api/client";
import { getInventory, type InventoryKind } from "@/api/endpoints/inventory";
import type { HostOverview, Label } from "@/api/schemas";
import { EmptyState } from "@/components/common/EmptyState";
import { NotFound } from "@/components/common/NotFound";
import { FactTile } from "@/components/common/FactTile";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Timestamps } from "@/components/common/Timestamps";
import { KindIcon } from "@/components/hosts/parts/HostBits";
import { Button } from "@/components/ui/Button";
import { labelColor } from "@/lib/labelColor";
import { labelStats } from "@/lib/labelStats";
import { plural } from "@/lib/utils";
import { LabelBadge } from "../LabelBadge";
import { eyebrow } from "@/components/common/Section";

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

const EXPORTS: { kind: InventoryKind; title: string; ext: string; type: string }[] = [
  { kind: "ansible", title: "Ansible inventory", ext: "yml", type: "application/yaml" },
  { kind: "ssh-config", title: "ssh_config", ext: "conf", type: "text/plain" },
];

/** #240: the label's hosts as files the backend builds — downloaded here,
 *  or fetched by `curl` with a token (same endpoints). */
function Exports({ label }: { label: Label }) {
  const [busy, setBusy] = useState<InventoryKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const download = async (e: (typeof EXPORTS)[number]) => {
    setBusy(e.kind);
    setError(null);
    try {
      const text = await getInventory(e.kind, label.name);
      const url = URL.createObjectURL(new Blob([text], { type: e.type }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `ipmaze-${label.name.replace(/[^\w-]+/g, "-")}.${e.ext}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(formatApiError(err));
    } finally {
      setBusy(null);
    }
  };
  return (
    <Section title="Export" hint={<span>hosts with a static address, by their first one</span>}>
      <div className="flex flex-wrap gap-2">
        {EXPORTS.map((e) => (
          <Button key={e.kind} variant="outline" size="sm" startContent={<Download size={13} />} isLoading={busy === e.kind} onPress={() => download(e)}>
            {e.title}
          </Button>
        ))}
      </div>
      {error && <p className="mt-2 text-xs text-danger">{error}</p>}
    </Section>
  );
}

/** The tiles hold counts: a size up from the default value. */
const count = "text-2xl";

/** The selected label, answer-first: who carries it, where, and with what. */
export default function LabelDetailPane(p: LabelDetailPaneProps) {
  if (!p.label) {
    return p.notFound ? (
      <NotFound icon={<Tag size={22} aria-hidden />} what="Label" back={{ onClick: p.onBack, label: "Labels" }} />
    ) : (
      <EmptyState
        icon={<Tag size={22} aria-hidden />}
        title="Select a label"
        description={`${plural(p.labelCount, "label")} on ${plural(p.rows.length, "host")}`}
      />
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
            {/* The selected item's heading (the page's h1 is the list pane's). */}
            <h2 className="min-w-0">
              <LabelBadge id={label.id} name={label.name} size="lg" />
            </h2>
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
        <FactTile label="Hosts" sub={`${share}% of all hosts`} valueClassName={count}>
          {n}
        </FactTile>
        <FactTile
          label="Physical · VMs"
          sub={n === 0 ? "—" : s.virtual === 0 ? "bare metal only" : s.physical === 0 ? "VMs only" : "mixed"}
          valueClassName={count}
        >
          {`${s.physical} · ${s.virtual}`}
        </FactTile>
        <FactTile label="Sites" sub={s.sites.map(([id]) => siteLabel(id)).join(", ") || "—"} valueClassName={count}>
          {s.sites.filter(([id]) => id).length}
        </FactTile>
        <FactTile label="Clusters" sub={s.clusters.map(([, name]) => name).join(", ") || "none"} valueClassName={count}>
          {s.clusters.length}
        </FactTile>
      </div>

      <Section
        title="Hosts carrying it"
        hint={
          n > 0 && (
            <>
              <span>by site, then cluster</span>
              <Link to={`/hosts?label=${label.id}`} className="inline-flex items-center gap-1 font-medium text-link hover:underline">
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
                              <Link to={`/hosts/${h.id}`} className="min-w-0 truncate font-mono hover:text-link">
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

      {n > 0 && <Exports label={label} />}

      <Timestamps id={label.id} created={label.created_at} updated={label.updated_at} className="px-4 py-4 sm:px-6" />
    </div>
  );
}
