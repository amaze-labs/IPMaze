import { memo, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dropdown } from "@heroui/react";
import { Ellipsis, Radar, TriangleAlert } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import { updateNetwork } from "@/api/endpoints/networks";
import { deleteScan } from "@/api/endpoints/scans";
import type { Network, Scan, ScanFinding } from "@/api/schemas";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ToggleSwitch } from "@/components/ui/fields";
import { locale } from "@/i18n";
import { timeAgo } from "@/lib/formatDate";
import { isNotice, isPoolUnknown, shortIp } from "@/lib/scanFinds";
import { useNow } from "@/lib/useNow";

import { FindRows } from "./FindRows";
import { IgnoredDialog } from "./IgnoredDialog";
import type { Registering } from "./RegisterDevice";

/** What the last scan of a network found (#595), on its page: only while it
 *  has one, there is nothing to set up here. Memoised: the page renders again
 *  at every address picked on the map. */
export const ScanFinds = memo(function ScanFinds({
  network,
  scan,
  canWrite,
  onRegister,
}: {
  network: Network;
  scan: Scan;
  canWrite: boolean;
  onRegister: (registering: Registering) => void;
}) {
  const { t } = useTranslation("scan");
  const [listOpen, setListOpen] = useState(false);

  // Takes the focus when what had it is gone with its row.
  const headingRef = useRef<HTMLHeadingElement>(null);

  const { noticed, unknownInPool, others } = useMemo(
    () => ({
      noticed: scan.findings.some(isNotice),
      unknownInPool: scan.findings.filter(isPoolUnknown),
      others: scan.findings.filter((f) => !isNotice(f) && !isPoolUnknown(f)),
    }),
    [scan.findings]
  );

  // Behind a router the pool's devices are only counted: nothing to list or
  // not. A viewer gets the row for what it holds.
  const hasPool = !!network.dhcp_start && !!network.dhcp_end && scan.method === "arp";
  const poolDiffers = unknownInPool.length > 0 || scan.pool_hidden > 0;
  const showPool = hasPool && (canWrite || poolDiffers);

  let nothing: string | null = null;
  // A notice already says why there is little to list.
  if (others.length === 0 && !noticed) {
    if (scan.answered === 0) nothing = t("nothing.answered");
    else if (poolDiffers) nothing = t("nothing.differsOutside");
    else nothing = t(scan.ignored.length > 0 ? "nothing.differsBut" : "nothing.differs");
  }

  return (
    <section className="border-b border-foreground/[0.06] px-4 py-5 md:px-6">
      <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1">
        <Radar size={14} className="text-default-400" aria-hidden />
        <h3 ref={headingRef} tabIndex={-1} className="text-sm font-medium outline-none">{t("title")}</h3>
        {scan.differences > 0 && (
          <span className="font-mono text-xs tabular-nums text-default-400">{scan.differences.toLocaleString(locale())}</span>
        )}
        <div className="flex items-center gap-1 text-xs text-default-400 max-sm:w-full sm:ml-auto">
          <p>
            <LastScan scan={scan} />
            {" · "}
            {t("answered", { count: scan.answered })}
            {scan.ignored.length > 0 && (
              <>
                {" · "}
                <button type="button" className="text-link hover:underline" onClick={() => setListOpen(true)}>
                  {t("ignored", { count: scan.ignored.length })}
                </button>
              </>
            )}
          </p>
          {canWrite && <ScanMenu scan={scan} />}
        </div>
      </div>

      <Notices scan={scan} />
      {nothing && <p className="text-[13px] text-default-500">{nothing}</p>}

      {(others.length > 0 || showPool) && (
        <div className="mt-3 divide-y divide-foreground/[0.06] overflow-hidden rounded-2xl border border-foreground/[0.06]">
          {others.length > 0 && <FindRows finds={others} scan={scan} canWrite={canWrite} onRegister={onRegister} headingRef={headingRef} />}
          {showPool && <PoolRow network={network} scan={scan} canWrite={canWrite} />}
          {showPool && unknownInPool.length > 0 && <FindRows finds={unknownInPool} scan={scan} canWrite={canWrite} onRegister={onRegister} headingRef={headingRef} />}
        </div>
      )}
      <IgnoredDialog scan={scan} canWrite={canWrite} isOpen={listOpen} onClose={() => setListOpen(false)} headingRef={headingRef} />
    </section>
  );
});

/** When it was: a warning once a newer one was to be expected. */
export function LastScan({ scan }: { scan: Scan }) {
  const { t } = useTranslation("scan");
  const now = useNow();
  const text = t("last", { ago: timeAgo(scan.scanned_at, now) });
  if (now <= Date.parse(scan.stale_at)) return text;
  return (
    <span className="text-warning" title={t("late")}>
      <TriangleAlert size={12} aria-hidden className="mr-1 inline align-[-1.5px]" />
      {text}
      <span className="sr-only"> ({t("late")})</span>
    </span>
  );
}

/** What the scan as a whole says, one line each, above its list. */
export function Notices({ scan }: { scan: Scan }) {
  return scan.findings
    .filter(isNotice)
    .map((f) => <Notice key={[f.kind, f.ip, ...f.macs.map((m) => m.mac)].join(" ")} f={f} scan={scan} />);
}

function Notice({ f, scan }: { f: ScanFinding; scan: Scan }) {
  const { t } = useTranslation("scan");
  const names = f.devices.flatMap((d) => d.name ?? []);
  const who = new Intl.ListFormat(locale(), { type: "conjunction" }).format(names.length > 0 ? names : f.macs.map((m) => m.mac));
  return (
    <p className="mb-2 flex gap-2 text-[13px] text-default-500">
      <TriangleAlert size={14} aria-hidden className="mt-[3px] shrink-0 text-warning" />
      <span className="min-w-0 break-words">
        {f.kind === "one_mac_many_addresses" ? (
          <Trans t={t} i18nKey="notice.manyAddresses" count={f.count ?? 0} values={{ who }} components={{ mono: <span className="font-mono text-foreground" /> }} />
        ) : f.kind === "every_address_answered" ? (
          t("notice.everyAddress", { count: f.count ?? 0 })
        ) : (
          t(scan.answered > 0 ? "notice.onlyGateway" : "notice.nothing")
        )}
      </span>
    </p>
  );
}

/** The DHCP pool, above its unknown devices: whether they are listed. */
function PoolRow({ network, scan, canWrite }: { network: Network; scan: Scan; canWrite: boolean }) {
  const { t } = useTranslation("scan");
  const queryClient = useQueryClient();
  const change = useMutation({
    mutationFn: (listed: boolean) => updateNetwork(network.id, { scan_ignores_pool: !listed }),
    // Pending until the finds are read again, so the switch doesn't go back
    // and forth.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["networks"] }),
  });
  return (
    <div className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 bg-foreground/[0.025] px-3.5 py-2 text-[13px]">
      <span className="font-medium">{t("pool.title")}</span>
      <span className="font-mono text-xs text-default-400">
        {network.dhcp_start} – {shortIp(network.dhcp_end!, network.dhcp_start!)}
      </span>
      {scan.pool_hidden > 0 && <span className="text-xs text-default-400">{t("pool.hidden", { count: scan.pool_hidden })}</span>}
      {canWrite && (
        <span className="flex items-center gap-2.5 sm:ml-auto">
          <span aria-hidden className="text-default-500">{t("pool.listUnknown")}</span>
          <ToggleSwitch
            size="sm"
            aria-label={t("pool.listUnknownAria")}
            isSelected={change.isPending ? change.variables : !network.scan_ignores_pool}
            isDisabled={change.isPending}
            onValueChange={(listed) => change.mutate(listed)}
          />
        </span>
      )}
    </div>
  );
}

function ScanMenu({ scan }: { scan: Scan }) {
  const { t } = useTranslation(["scan", "common"]);
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const remove = useMutation({
    mutationFn: () => deleteScan(scan.network_id),
    onSuccess: () => setAsking(false),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["networks"] }),
  });
  return (
    <>
      <Dropdown>
        <Dropdown.Trigger
          aria-label={t("more")}
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-full text-default-400 outline-none transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/50"
        >
          <Ellipsis size={16} aria-hidden />
        </Dropdown.Trigger>
        <Dropdown.Popover placement="bottom end" className="border border-foreground/[0.08] bg-content1/95 backdrop-blur-xl">
          <Dropdown.Menu aria-label={t("more")} onAction={() => setAsking(true)}>
            <Dropdown.Item id="delete" textValue={t("delete.action")} variant="danger">
              {t("delete.action")}
            </Dropdown.Item>
          </Dropdown.Menu>
        </Dropdown.Popover>
      </Dropdown>
      <ConfirmDialog
        isOpen={asking}
        onClose={() => setAsking(false)}
        onConfirm={() => remove.mutate()}
        title={t("delete.title")}
        description={
          <Trans t={t} i18nKey="delete.description" values={{ subnet: scan.subnet }} components={{ mono: <span className="font-mono" /> }} />
        }
        confirmLabel={t("common:actions.delete")}
        isLoading={remove.isPending}
      />
    </>
  );
}
