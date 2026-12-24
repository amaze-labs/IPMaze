import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import type { Cluster, Host } from "@/api/schemas";
import { EntityMultiPicker } from "@/components/common/EntityMultiPicker";
import { fieldLabel, fieldLabelSuffix } from "@/components/ui/fields";
import { locale } from "@/i18n";

/**
 * Where a VM, or a virtual appliance, may run (#133): the eligible nodes, then
 * the current one. The one rule is that the nodes share a cluster, so as soon
 * as the first is picked the list narrows to it: the invalid combination is
 * not offered instead of coming back as a 422.
 */
export function PlacementFields({
  hosts,
  clusters,
  selfId,
  nodeIds,
  primaryId,
  onChange,
}: {
  hosts: Host[];
  clusters: Cluster[];
  /** The host being edited: never its own node. */
  selfId?: string;
  nodeIds: string[];
  /** The current node, "" = unknown. Always within `nodeIds`. */
  primaryId: string;
  onChange: (nodeIds: string[], primaryId: string) => void;
}) {
  const { t } = useTranslation(["hosts", "common"]);
  const physical = useMemo(() => hosts.filter((h) => h.kind === "physical" && h.id !== selfId), [hosts, selfId]);
  const candidates = useMemo(() => {
    const first = physical.find((h) => nodeIds.includes(h.id));
    return first ? physical.filter((h) => (h.cluster_id ?? null) === (first.cluster_id ?? null)) : physical;
  }, [physical, nodeIds]);

  // "Unknown" is a real answer, not an empty field: under HA the current node
  // changes without anyone editing this form.
  const choices = [...nodeIds, ""];

  return (
    <div>
      <label htmlFor="placement-nodes" className={fieldLabel}>
        {t("hostForm.placementNodes")} <span className={fieldLabelSuffix}>{t("hostForm.placementSuffix")}</span>
      </label>
      {physical.length === 0 ? (
        <p className="text-xs text-default-500/80 italic pl-1 py-2">{t("hostForm.noPhysical")}</p>
      ) : (
        <>
          <EntityMultiPicker<Host>
            id="placement-nodes"
            ariaLabel={t("hostForm.placementNodes")}
            items={candidates}
            selectedIds={nodeIds}
            // Never pick a current node on the user's behalf: an unlisted
            // primary falls back to "unknown", not to ids[0].
            onChange={(ids) => onChange(ids, ids.includes(primaryId) ? primaryId : "")}
            getKey={(h) => h.id}
            searchText={(h) => h.hostname}
            sortBy={(a, b) => a.hostname.localeCompare(b.hostname, locale(), { sensitivity: "base" })}
            getTitle={(h) => h.hostname}
            getDescription={(h) => {
              const cluster = clusters.find((c) => c.id === h.cluster_id);
              return [cluster?.name, h.description].filter(Boolean).join(" · ") || undefined;
            }}
            renderChip={(h) => h.hostname}
            placeholder={t("hostForm.addPlacement")}
            emptyPlaceholder={t("hostForm.noPhysicalAvailable")}
          />
          {nodeIds.length > 0 && (
            <div className="mt-3 flex flex-col gap-1.5" role="radiogroup" aria-label={t("hostForm.primaryNode")}>
              <span className="text-[10px] uppercase tracking-[0.18em] text-default-500 pl-1">{t("hostForm.primaryNode")}</span>
              <p className="text-[11px] text-default-500/80 pl-1 -mt-0.5">{t("hostForm.primaryHint")}</p>
              {choices.map((id) => {
                const isPrimary = primaryId === id;
                return (
                  <button
                    key={id || "unknown"}
                    type="button"
                    role="radio"
                    aria-checked={isPrimary}
                    onClick={() => onChange(nodeIds, id)}
                    className={
                      "flex items-center gap-2.5 rounded-lg border px-2.5 py-2 text-left text-sm transition-colors " +
                      (isPrimary
                        ? "border-primary/50 bg-primary/10 text-foreground"
                        : "border-foreground/[0.08] bg-foreground/[0.02] text-default-500 hover:text-foreground hover:bg-foreground/[0.04]")
                    }
                  >
                    <span
                      className={
                        "flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors " +
                        (isPrimary ? "border-primary" : "border-default-400")
                      }
                    >
                      {isPrimary && <span className="h-2 w-2 rounded-full bg-primary" />}
                    </span>
                    {id ? (
                      <span className="font-mono">{hosts.find((h) => h.id === id)?.hostname ?? id}</span>
                    ) : (
                      <span>{t("hostForm.unknownHa")}</span>
                    )}
                    {id && isPrimary && (
                      <span className="ml-auto text-[10px] uppercase tracking-wider text-primary">{t("bondForm.primary")}</span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}
