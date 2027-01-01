import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Spinner } from "@heroui/react";
import { Cable, GitCommitHorizontal, Pencil, Printer, RefreshCw, Trash2, X } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";
import { useNavigate, useParams } from "react-router-dom";

import { deleteInLineDevice, getInLineOverview, inLineOverviewKey, setPath, type PathEnd } from "@/api/endpoints/inLineDevices";
import { listSites } from "@/api/endpoints/sites";
import type { InLineOverview, InLinePass } from "@/api/schemas";
import { useCanChange, useSiteAccess } from "@/auth/siteAccess";
import { invalidateWiring } from "@/components/bonds/wiring";
import { BackLink } from "@/components/common/BackLink";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { EmptyState } from "@/components/common/EmptyState";
import { NotFound } from "@/components/common/NotFound";
import { PrintLabelModal } from "@/components/common/PrintLabelModal";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { detailTitle, eyebrow, Section, section } from "@/components/common/Section";
import { EditPathButton } from "@/components/inLine/EditPathModal";
import { InLineFormModal } from "@/components/inLine/InLineFormModal";
import { InLineKindChip, InLineKindIcon, inLineKind, PassChain, PassRow } from "@/components/inLine/parts";
import { PositionStrip } from "@/components/inLine/PositionStrip";
import { MentionsSection } from "@/components/pages/MentionsSection";
import { Button } from "@/components/ui/Button";
import { locale } from "@/i18n";
import { nodeText, passNodes, passOrigins, poweredNames } from "@/lib/inLine";
import { pathDraft, pathHidden } from "@/lib/pathSteps";
import { usePageTitle } from "@/lib/pageTitle";
import { poeName } from "@/lib/poe";

function Count({ n, of, label }: { n: number; of?: number; label: string }) {
  return (
    <div>
      <b className="mr-1.5 font-mono text-[28px] font-semibold tabular-nums">
        {n}
        {of != null && <span className="text-base text-default-400">/{of}</span>}
      </b>
      <span className="text-[13px] text-default-400">{label}</span>
    </div>
  );
}

const names = (list: string[]) => new Intl.ListFormat(locale(), { type: "conjunction" }).format(list);

/** What the picked position has on it. */
function PositionPane({ d, position, onClose }: { d: InLineOverview; position: number | null; onClose: () => void }) {
  const { t } = useTranslation("inLine");
  if (position == null) {
    return (
      <div className="flex min-h-[140px] flex-col items-center justify-center gap-1 rounded-[18px] border border-dashed border-foreground/[0.1] p-4 text-center text-[12.5px] text-default-400">
        <Cable size={18} aria-hidden className="mb-1" />
        {t("detail.pick")}
      </div>
    );
  }
  const pass = d.passes.find((p) => p.position === position);
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-[18px] border border-foreground/[0.08] bg-content1 p-3.5">
      <div className="flex items-center gap-2">
        <h3 className="truncate font-mono text-lg font-semibold">{t("detail.position", { n: position })}</h3>
        <Button size="sm" variant="ghost" isIconOnly aria-label={t("detail.closePosition")} className="ml-auto text-default-400" onPress={onClose}>
          <X size={14} />
        </Button>
      </div>
      {pass ? (
        <>
          <PassBox pass={pass} selfId={d.id} />
          <PassActions pass={pass} d={d} />
        </>
      ) : <p className="text-[12.5px] text-default-400">{t(d.used.includes(position) ? "detail.usedPosition" : "detail.freePosition")}</p>}
    </div>
  );
}

function PassBox({ pass, selfId }: { pass: InLinePass; selfId: string }) {
  const { t } = useTranslation("inLine");
  return (
    <div className="flex flex-col gap-1 rounded-2xl border border-foreground/[0.1] px-3 py-2.5 text-[12.5px]">
      <span className={eyebrow}>{t(pass.uplink ? "detail.line" : "detail.cable")}</span>
      <PassChain pass={pass} selfId={selfId} />
    </div>
  );
}

/** Change where the connection goes, or only take this device off it. */
function PassActions({ pass, d }: { pass: InLinePass; d: InLineOverview }) {
  const { t } = useTranslation(["inLine", "common"]);
  const { canChange } = useSiteAccess();
  const queryClient = useQueryClient();
  const line = !!pass.uplink;
  const { a } = pass;
  const farHidden = !line && !pass.b;
  const canWrite = [a, pass.b].every((p) => !p || canChange(p.appliance_id ?? p.host_id));
  const end: PathEnd =
    a.kind === "host"
      ? { line, host_id: a.host_id!, interface_id: a.interface_id! }
      : { line, appliance_id: a.appliance_id!, port_id: a.port_id! };
  const takeOff = useMutation({
    mutationFn: () => setPath(end, pathDraft(pass.path).filter((s) => s.device_id !== d.id)),
    onSuccess: () => invalidateWiring(queryClient),
  });
  const ends = passNodes(pass).filter((n) => n.kind !== "step").map(nodeText);
  return (
    <div className="flex flex-wrap gap-2">
      <EditPathButton
        label={t("path.edit")}
        canWrite={canWrite}
        target={{ end, path: pass.path, site: d.site_id, from: (a.kind === "host" ? a.hostname : a.appliance_name) ?? "", context: ends.join(" → "), farHidden }}
      />
      <ReadOnlyTooltip show={!canWrite}>
        <Button variant="outline" size="sm" startContent={<X size={13} />} isLoading={takeOff.isPending} isDisabled={!canWrite || farHidden || pathHidden(pass.path)} onPress={() => takeOff.mutate()}>
          {t(line ? "path.takeOffLine" : "path.takeOffCable")}
        </Button>
      </ReadOnlyTooltip>
    </div>
  );
}

/** One in-line device (#749): how much of it is in use, its positions with
 *  what passes through the picked one, then everything that does. */
export function InLineDeviceDetailsPage() {
  const { deviceId = "" } = useParams<{ deviceId: string }>();
  const { t } = useTranslation(["inLine", "common"]);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const canWrite = useCanChange(deviceId);
  const q = useQuery({ queryKey: inLineOverviewKey(deviceId), queryFn: () => getInLineOverview(deviceId), refetchOnMount: "always" });
  const sitesQ = useQuery({ queryKey: ["sites"], queryFn: listSites });
  // The device it was picked on, too: another one opens with nothing picked.
  const [pick, setPick] = useState<{ id: string; n: number } | null>(null);
  // A snapshot taken on Edit: a refetch would reset the form.
  const [editing, setEditing] = useState<InLineOverview | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);
  const d = q.data;
  usePageTitle(d?.name, t("title"));

  const remove = useMutation({
    mutationFn: (id: string) => deleteInLineDevice(id),
    onSuccess: () => {
      invalidateWiring(queryClient);
      navigate("/in-line-devices");
    },
  });

  if (q.isLoading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner color="accent" size="lg" />
      </div>
    );
  }
  if (!d) {
    if (q.isSuccess || (q.error as { status?: number } | null)?.status === 404) {
      return <NotFound icon={<GitCommitHorizontal size={24} />} what={t("one")} back={{ to: "/in-line-devices", label: t("title") }} />;
    }
    return (
      <EmptyState
        icon={<GitCommitHorizontal size={24} />}
        title={t("detail.loadError")}
        description={(q.error as Error | null)?.message}
        action={{ label: t("common:actions.retry"), icon: <RefreshCw size={14} />, onClick: () => void q.refetch() }}
      />
    );
  }

  const site = sitesQ.data?.find((s) => s.id === d.site_id);
  const many = d.positions > 1;
  const picked = pick?.id === d.id && pick.n <= d.positions ? pick.n : null;
  const passes = [...d.passes].sort((a, b) => a.position - b.position);
  const lines = passes.filter((p) => p.uplink).length;
  const cables = passes.length - lines;
  const further = passes.filter((p) => p.path.length > 1).length;
  const powers = poweredNames(d);
  const origins = passOrigins(d);
  const bold = { b: <b className="font-semibold text-foreground" /> };

  return (
    <div className="animate-fade-in @container">
      <BackLink to="/in-line-devices" label={t("title")} context={site?.name} className="mb-4" />
      <header className="mb-[18px] flex flex-wrap items-start gap-4">
        <div className="min-w-0 flex-1">
          <h1 className={`flex items-center gap-3 ${detailTitle}`}>
            <InLineKindIcon kind={d.kind} size={26} />
            <span className="truncate">{d.name}</span>
          </h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[13.5px] text-default-600">
            <InLineKindChip kind={d.kind} />
            {d.model && <span>{d.model}</span>}
            {d.description && <span className="text-default-400">{d.model ? `· ${d.description}` : d.description}</span>}
          </div>
        </div>
        <div className="flex gap-2 max-sm:w-full">
          <ReadOnlyTooltip show={!canWrite}>
            <Button variant="outline" size="sm" startContent={<Pencil size={13} />} isDisabled={!canWrite} onPress={() => setEditing(d)}>
              {t("common:actions.edit")}
            </Button>
          </ReadOnlyTooltip>
          <Button variant="outline" size="sm" startContent={<Printer size={13} />} onPress={() => setPrintOpen(true)}>
            {t("detail.printLabel")}
          </Button>
          <ReadOnlyTooltip show={!canWrite}>
            <Button variant="danger-soft" size="sm" startContent={<Trash2 size={13} />} isDisabled={!canWrite} onPress={() => setDeleteOpen(true)}>
              {t("common:actions.delete")}
            </Button>
          </ReadOnlyTooltip>
        </div>
      </header>

      <div className={`${section} mb-[18px] flex min-w-0 flex-wrap items-baseline gap-x-7 gap-y-3 px-[22px] py-[18px]`}>
        {many && (
          <>
            <Count n={d.used.length} of={d.positions} label={t("detail.positionsInUse")} />
            {cables > 0 && <Count n={cables} label={t("detail.cables", { count: cables })} />}
            {lines > 0 && <Count n={lines} label={t("detail.lines", { count: lines })} />}
            {further > 0 && <Count n={further} label={t("detail.goOn", { count: further })} />}
          </>
        )}
        <p className={`text-[13.5px] text-default-600 ${many ? "basis-full" : ""}`}>
          {d.used.length === 0 ? (
            t("detail.nothing")
          ) : powers.length ? (
            <Trans
              t={t}
              i18nKey={d.poe_standard ? "detail.powers" : "detail.powersUnrecorded"}
              values={{ name: names(powers), standard: d.poe_standard ? poeName(d.poe_standard) : "" }}
              components={bold}
            />
          ) : passes.length === d.used.length ? (
            <Trans t={t} i18nKey="detail.from" count={passes.length} values={{ names: names(origins) }} components={bold} />
          ) : (
            t("detail.count", { count: d.used.length })
          )}
        </p>
      </div>

      {many && (
        <Section title={t("detail.frontPanel")} right={t("detail.hint", { count: d.positions })} className="mb-[18px]">
          <div className="grid gap-[18px] @3xl:grid-cols-[minmax(0,1fr)_300px]">
            <div className="min-w-0">
              {/* Room for the picked position's outline. */}
              <PositionStrip device={d} selected={picked} onSelect={(n) => setPick(picked === n ? null : { id: d.id, n })} />
              <div className="mt-3 flex gap-4 text-[11.5px] text-default-400">
                <span className="inline-flex items-center gap-1.5">
                  <span aria-hidden className="size-2.5 rounded-[3px] bg-default-400" />
                  {t("detail.legendUsed")}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span aria-hidden className="size-2.5 rounded-[3px] ring-1 ring-inset ring-foreground/25" />
                  {t("detail.legendFree")}
                </span>
              </div>
            </div>
            <PositionPane d={d} position={picked} onClose={() => setPick(null)} />
          </div>
        </Section>
      )}

      {passes.length > 0 && (
        <Section title={t("detail.through")} right={many ? passes.length : undefined}>
          {many ? (
            <div>
              {passes.map((p) => (
                <div key={p.position} className="flex flex-col gap-1 border-t border-foreground/[0.06] py-2 first:border-t-0 sm:flex-row sm:items-center sm:gap-4">
                  <button
                    type="button"
                    onClick={() => setPick({ id: d.id, n: p.position })}
                    className="w-fit shrink-0 text-left font-mono text-[11.5px] text-default-400 hover:text-foreground sm:w-24"
                  >
                    {t("detail.position", { n: p.position })}
                  </button>
                  <PassRow pass={p} selfId={d.id} />
                </div>
              ))}
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              <PassChain pass={passes[0]} selfId={d.id} />
              <PassActions pass={passes[0]} d={d} />
            </div>
          )}
        </Section>
      )}

      <MentionsSection link={{ kind: "in-line-device", id: d.id }} />

      <InLineFormModal isOpen={!!editing} onClose={() => setEditing(null)} device={editing} sites={sitesQ.data ?? []} />
      <PrintLabelModal
        target={
          printOpen
            ? {
                name: d.name,
                path: `/in-line-devices/${d.id}`,
                address: null,
                site: site?.name ?? null,
                extra: [d.model, d.description].filter(Boolean).join(" · ") || null,
                kind: inLineKind(d.kind),
              }
            : null
        }
        context={
          <>
            <span className="font-mono">{d.name}</span>
            {site && ` · ${site.name}`}
          </>
        }
        extraLabel={t("detail.printExtra")}
        onClose={() => setPrintOpen(false)}
      />
      <ConfirmDialog
        isOpen={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={() => remove.mutate(d.id)}
        title={<Trans t={t} i18nKey="detail.delete.title" values={{ name: d.name }} components={{ mono: <span className="font-mono" /> }} />}
        description={
          <>
            {d.used.length > 0 && (
              <>
                <Trans t={t} i18nKey="detail.delete.inUse" count={d.used.length} components={bold} />{" "}
              </>
            )}
            {powers.length > 0 && `${t("detail.delete.unpowered", { count: powers.length, names: names(powers) })} `}
            {t("detail.delete.final")}
          </>
        }
        confirmLabel={t("detail.delete.ok")}
        cancelLabel={t("common:actions.cancel")}
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={remove.isPending}
      />
    </div>
  );
}
