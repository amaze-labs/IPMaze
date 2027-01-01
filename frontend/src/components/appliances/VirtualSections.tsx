import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Trans, useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { Pencil, Plus, Trash2 } from "lucide-react";

import { deleteAppliancePort } from "@/api/endpoints/appliances";
import type { ApplianceOverview, OverviewPort, PortRole } from "@/api/schemas";
import { VirtualPortModal } from "@/components/appliances/VirtualPortModal";
import { Chip } from "@/components/common/Chip";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { LinesGoNote } from "@/components/common/LinesGoNote";
import { Section } from "@/components/common/Section";
import { Button } from "@/components/ui/Button";
import { portName } from "@/lib/ports";
import { invalidatePublicAddresses } from "@/lib/publicAddresses";
import { uplinkKind } from "@/lib/uplinks";
import { nodesHidden } from "@/lib/hostTree";
import { HiddenEnd } from "@/components/common/HiddenEnd";

const row = "flex flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-foreground/[0.06] py-2 text-[13px] first:border-t-0";
const hostLink = "font-mono hover:underline";

/** What a virtual appliance has instead of a front panel (#584): its
 *  interfaces, and where it runs. */
export function VirtualSections({ a, canWrite }: { a: ApplianceOverview; canWrite: boolean }) {
  const { t } = useTranslation(["appliances", "common"]);
  const queryClient = useQueryClient();
  // `undefined` closed, `null` adding, a port editing.
  const [editing, setEditing] = useState<OverviewPort | null | undefined>(undefined);
  const [deleting, setDeleting] = useState<OverviewPort | null>(null);
  const remove = useMutation({
    mutationFn: async (port: OverviewPort) => deleteAppliancePort(a.id, port.id),
    onSuccess: () => {
      invalidatePublicAddresses(queryClient);
      queryClient.invalidateQueries({ queryKey: ["appliances"] });
      queryClient.invalidateQueries({ queryKey: ["appliance", a.id] });
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      setDeleting(null);
    },
  });
  const ports = [...a.ports].sort((x, y) => x.number - y.number);

  return (
    <>
      <div className="mb-[18px] grid gap-[18px] @4xl:grid-cols-[minmax(0,1fr)_300px] @4xl:items-start">
        <Section
          title={t("virtual.interfaces")}
          right={
            canWrite && (
              <button type="button" onClick={() => setEditing(null)} className="inline-flex items-center gap-1 font-medium text-link hover:underline">
                <Plus size={12} aria-hidden />
                {t("virtual.addInterface")}
              </button>
            )
          }
        >
          <div>
            {ports.map((p) => (
              <div key={p.id} className={row}>
                <span className="min-w-[90px] font-mono font-medium">{portName(p, a.kind)}</span>
                <Chip>{t(`role.${p.role}` as `role.${PortRole}`)}</Chip>
                {p.mac && <span className="font-mono text-xs text-default-500">{p.mac}</span>}
                {p.bridges.map((b) => (
                  <Link key={b.interface_id} to={`/hosts/${b.host_id}`} className="font-mono text-xs text-default-500 hover:underline">
                    {b.hostname} · {b.label}
                  </Link>
                ))}
                {p.uplink && (
                  <span className="text-xs text-default-500">{[uplinkKind(p.uplink), p.uplink.carrier].filter(Boolean).join(" · ")}</span>
                )}
                {canWrite && (
                  <span className="ml-auto flex gap-1">
                    <Button variant="ghost" size="sm" isIconOnly aria-label={t("virtual.editInterface")} onPress={() => setEditing(p)}>
                      <Pencil size={13} />
                    </Button>
                    <Button variant="ghost" size="sm" isIconOnly aria-label={t("common:actions.delete")} onPress={() => setDeleting(p)}>
                      <Trash2 size={13} />
                    </Button>
                  </span>
                )}
              </div>
            ))}
          </div>
          {ports.length === 0 && <p className="text-[13px] text-default-400">{t("virtual.noInterfaces")}</p>}
        </Section>

        <Section title={t("virtual.runsOn")}>
          <div>
            {a.parents.map((h) => (
              <div key={h.id} className={row}>
                <Link to={`/hosts/${h.id}`} className={hostLink}>
                  {h.hostname}
                </Link>
                {h.id === a.parent_host_id && <Chip tone="success">{t("virtual.current")}</Chip>}
              </div>
            ))}
            {nodesHidden(a) && <HiddenEnd className="text-[13px]" />}
          </div>
          {nodesHidden(a) ? null : a.parents.length === 0 ? (
            <p className="text-[13px] text-default-400">{t("virtual.noParents")}</p>
          ) : (
            <p className="mt-2 text-xs text-default-400">
              {a.cluster && (
                <>
                  <Link to={`/clusters/${a.cluster.id}`} className="hover:underline">
                    {a.cluster.name}
                  </Link>
                  {!a.parent_host_id && " · "}
                </>
              )}
              {!a.parent_host_id && t("virtual.currentUnknown")}
            </p>
          )}
          {a.pair.length > 0 && (
            <p className="mt-2 text-xs text-default-500">
              {t("virtual.pair")}{" "}
              {a.pair.map((x, i) => (
                <span key={x.id}>
                  {i > 0 && ", "}
                  <Link to={`/appliances/${x.id}`} className={hostLink}>
                    {x.name}
                  </Link>
                </span>
              ))}
            </p>
          )}
        </Section>
      </div>

      <VirtualPortModal isOpen={editing !== undefined} onClose={() => setEditing(undefined)} a={a} port={editing ?? null} />
      <ConfirmDialog
        isOpen={!!deleting}
        onClose={() => setDeleting(null)}
        onConfirm={() => deleting && remove.mutate(deleting)}
        title={
          <Trans
            t={t}
            i18nKey="virtual.deleteTitle"
            values={{ name: deleting ? portName(deleting, a.kind) : "" }}
            components={{ mono: <span className="font-mono" /> }}
          />
        }
        description={
          <>
            {t("virtual.deleteBody")}
            <LinesGoNote lines={deleting?.uplink ? [deleting.uplink] : []} />
          </>
        }
        confirmLabel={t("common:actions.delete")}
        cancelLabel={t("common:actions.cancel")}
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={remove.isPending}
      />
    </>
  );
}
