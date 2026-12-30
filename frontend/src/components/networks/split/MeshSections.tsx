import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import type {
  Network,
  NetworkAddress,
  Overlay,
  OverlayMember,
  OverlayRoute,
  Site,
} from "@/api/schemas";
import {
  deleteOverlayMember,
  listOverlayMembers,
  listOverlayRoutes,
} from "@/api/endpoints/overlays";
import { useSiteAccess } from "@/auth/siteAccess";
import { Chip } from "@/components/common/Chip";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { eyebrow } from "@/components/common/Section";
import { MeshMemberFormModal } from "@/components/networks/MeshMemberFormModal";
import { MeshRouteFormModal } from "@/components/networks/MeshRouteFormModal";
import { invalidateMeshes } from "@/components/sites/MeshJoinModal";
import { Button } from "@/components/ui/Button";
import { locale } from "@/i18n";
import { ipToInt } from "@/lib/subnet";

const mono = "font-mono tabular-nums";
const byName = (a: string, b: string) =>
  a.localeCompare(b, locale(), { numeric: true });

/** A member's address: its own (`overlay_ip`), else its host's on the mesh
 *  range — the address rows the pane already loads. */
function memberAddress(
  m: OverlayMember,
  addresses: NetworkAddress[],
): string | null {
  if (m.overlay_ip) return m.overlay_ip;
  if (!m.host_id) return null;
  return (
    addresses.find((a) => a.kind === "host" && a.host_id === m.host_id)?.ip ??
    null
  );
}

function memberHref(m: OverlayMember): string | null {
  if (m.host_id) return `/hosts/${m.host_id}`;
  if (m.appliance_id) return `/appliances/${m.appliance_id}`;
  return null;
}

/**
 * Every node of the mesh (#401): its routing peers and the roaming laptops
 * and phones that join it. A manual mesh adds, edits and deletes them here;
 * an integration's lists them read-only, and only when it has some (#190).
 */
export function MeshMembersSection({
  overlay,
  network,
  addresses,
  canWrite,
}: {
  overlay: Overlay;
  network: Network | null;
  addresses: NetworkAddress[];
  canWrite: boolean;
}) {
  const { t } = useTranslation(["networks", "common"]);
  const { canChange } = useSiteAccess();
  const queryClient = useQueryClient();
  const manual = !overlay.external_source;
  // Under ["overlays"], so every mesh write (invalidateMeshes) refreshes it.
  const membersQ = useQuery({
    queryKey: ["overlays", overlay.id, "members"],
    queryFn: () => listOverlayMembers(overlay.id),
  });
  const [editing, setEditing] = useState<OverlayMember | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [deleting, setDeleting] = useState<OverlayMember | null>(null);

  const remove = useMutation({
    mutationFn: (m: OverlayMember) => deleteOverlayMember(overlay.id, m.id),
    onSuccess: () => {
      invalidateMeshes(queryClient);
      setDeleting(null);
    },
  });

  const members = useMemo(
    () =>
      [...(membersQ.data ?? [])].sort(
        (a, b) =>
          Number(b.is_router) - Number(a.is_router) || byName(a.name, b.name),
      ),
    [membersQ.data],
  );

  if (!manual && members.length === 0) return null;

  const open = (m: OverlayMember | null) => {
    setEditing(m);
    setFormOpen(true);
  };

  return (
    <section className="px-4 md:px-6 py-5 border-b border-foreground/[0.06]">
      <div className="mb-3 flex items-center gap-2">
        <h3 className={eyebrow}>{t("meshPane.members.title")}</h3>
        {membersQ.isSuccess && (
          <span className={`${mono} text-xs text-default-400`}>
            {members.length}
          </span>
        )}
        {manual && (
          <ReadOnlyTooltip show={!canWrite}>
            <Button
              size="sm"
              variant="ghost"
              className="ml-auto text-link"
              isDisabled={!canWrite}
              startContent={<Plus size={14} />}
              onPress={() => open(null)}
            >
              {t("meshPane.members.add")}
            </Button>
          </ReadOnlyTooltip>
        )}
      </div>
      {membersQ.isLoading ? (
        <p className="text-xs text-default-400">
          {t("meshPane.members.loading")}
        </p>
      ) : members.length === 0 ? (
        <p className="text-xs text-default-400">{t("meshPane.members.none")}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-foreground/[0.06] text-sm">
          {members.map((m) => {
            const href = memberHref(m);
            const address = memberAddress(m, addresses);
            return (
              <li key={m.id} className="flex items-center gap-3 py-2">
                <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                  {href ? (
                    <Link
                      to={href}
                      className={`${mono} text-link hover:underline underline-offset-2 break-all`}
                    >
                      {m.name}
                    </Link>
                  ) : (
                    <span className={`${mono} break-all`}>{m.name}</span>
                  )}
                  {m.is_router && (
                    <Chip tone="secondary">{t("meshPane.members.router")}</Chip>
                  )}
                  {m.appliance_id && (
                    <Chip tone="appliance">{t("kinds.appliance")}</Chip>
                  )}
                  <Chip tone="muted">
                    {t(`meshPane.members.kinds.${kindKey(m.kind)}`)}
                  </Chip>
                </span>
                <span
                  className={`${mono} w-28 shrink-0 text-right text-default-500`}
                >
                  {address ?? "—"}
                </span>
                {manual && (
                  <span className="flex shrink-0 gap-1">
                    <ReadOnlyTooltip show={!canChange(m.id)}>
                      <Button
                        isIconOnly
                        size="sm"
                        variant="ghost"
                        isDisabled={!canChange(m.id)}
                        aria-label={t("meshPane.members.editAria", {
                          name: m.name,
                        })}
                        onPress={() => open(m)}
                      >
                        <Pencil size={14} />
                      </Button>
                    </ReadOnlyTooltip>
                    <ReadOnlyTooltip show={!canChange(m.id)}>
                      <Button
                        isIconOnly
                        size="sm"
                        variant="ghost"
                        className="text-danger"
                        isDisabled={!canChange(m.id)}
                        aria-label={t("meshPane.members.deleteAria", {
                          name: m.name,
                        })}
                        onPress={() => setDeleting(m)}
                      >
                        <Trash2 size={14} />
                      </Button>
                    </ReadOnlyTooltip>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {manual && (
        <>
          <MeshMemberFormModal
            overlay={overlay}
            network={network}
            member={editing}
            isOpen={formOpen}
            onClose={() => setFormOpen(false)}
          />
          <ConfirmDialog
            isOpen={!!deleting}
            onClose={() => setDeleting(null)}
            onConfirm={() => deleting && remove.mutate(deleting)}
            title={t("meshPane.members.deleteTitle")}
            description={
              deleting?.is_router
                ? t("meshPane.members.deleteRouter", { name: deleting.name })
                : t("meshPane.members.deleteDescription", {
                    name: deleting?.name ?? "",
                  })
            }
            confirmLabel={t("common:actions.delete")}
            isLoading={remove.isPending}
          />
        </>
      )}
    </section>
  );
}

const kindKey = (kind: string) =>
  kind === "server" || kind === "user_device" ? kind : "unknown";

/**
 * Each route of the mesh (#401), one row per advertising router: what it
 * exposes, where, and how (metric, masquerade, in use). A manual mesh edits
 * those three here; the entries themselves are the site's mesh dialog.
 */
export function MeshRoutesSection({
  overlay,
  sites,
  canWrite,
}: {
  overlay: Overlay;
  sites: Site[];
  canWrite: boolean;
}) {
  const { t } = useTranslation(["networks", "sites"]);
  const { canChange } = useSiteAccess();
  const manual = !overlay.external_source;
  // The Networks page's own key for the routes, so they are fetched once.
  const routesQ = useQuery({
    queryKey: ["overlays", overlay.id, "routes"],
    queryFn: () => listOverlayRoutes(overlay.id),
  });
  const membersQ = useQuery({
    queryKey: ["overlays", overlay.id, "members"],
    queryFn: () => listOverlayMembers(overlay.id),
  });
  const [editing, setEditing] = useState<OverlayRoute | null>(null);

  const siteName = useMemo(
    () => new Map(sites.map((s) => [s.id, s.name])),
    [sites],
  );
  const memberName = useMemo(
    () => new Map((membersQ.data ?? []).map((m) => [m.id, m.name])),
    [membersQ.data],
  );
  const routes = useMemo(
    () =>
      [...(routesQ.data ?? [])].sort(
        (a, b) =>
          byName(
            siteName.get(a.site_id) ?? "",
            siteName.get(b.site_id) ?? "",
          ) ||
          ipToInt(a.subnet.split("/")[0]) - ipToInt(b.subnet.split("/")[0]) ||
          a.metric - b.metric,
      ),
    [routesQ.data, siteName],
  );

  if (routes.length === 0) return null;

  return (
    <section className="px-4 md:px-6 py-5 border-b border-foreground/[0.06]">
      <div className="mb-3 flex items-center gap-2">
        <h3 className={eyebrow}>{t("meshPane.routes.title")}</h3>
        <span className={`${mono} text-xs text-default-400`}>
          {routes.length}
        </span>
      </div>
      <ul className="flex flex-col divide-y divide-foreground/[0.06] text-sm">
        {routes.map((r) => {
          const router = memberName.get(r.router_member_id) ?? "—";
          return (
            <li
              key={r.id}
              className={`flex flex-wrap items-center gap-x-3 gap-y-1 py-2 ${r.enabled ? "" : "opacity-60"}`}
            >
              <span className="min-w-0 flex-1 basis-48">
                <span className={mono}>
                  {r.name && (
                    <>
                      {r.name} <span className="text-default-400">·</span>{" "}
                    </>
                  )}
                  {r.subnet}
                </span>
                <span className="block text-xs text-default-400">
                  {siteName.get(r.site_id) ?? t("sites:links.unknownSite")} ·{" "}
                  <span className={mono}>{router}</span>
                </span>
              </span>
              <span className={`${mono} text-xs text-default-500`}>
                {t("meshPane.routes.metricShort", { metric: r.metric })}
              </span>
              <span className="flex flex-wrap items-center gap-1">
                {r.masquerade && (
                  <Chip tone="muted">{t("meshPane.routes.nat")}</Chip>
                )}
                {!r.enabled && (
                  <Chip tone="warning">{t("meshPane.routes.disabled")}</Chip>
                )}
              </span>
              {manual && (
                <ReadOnlyTooltip show={!canChange(r.id)}>
                  <Button
                    isIconOnly
                    size="sm"
                    variant="ghost"
                    className="ml-auto"
                    isDisabled={!canChange(r.id)}
                    aria-label={t("meshPane.routes.editAria", {
                      subnet: r.subnet,
                      router,
                    })}
                    onPress={() => setEditing(r)}
                  >
                    <Pencil size={14} />
                  </Button>
                </ReadOnlyTooltip>
              )}
            </li>
          );
        })}
      </ul>
      {manual && (
        <MeshRouteFormModal
          overlay={overlay}
          route={editing}
          routerName={
            editing ? (memberName.get(editing.router_member_id) ?? "—") : ""
          }
          isOpen={!!editing}
          onClose={() => setEditing(null)}
        />
      )}
    </section>
  );
}
