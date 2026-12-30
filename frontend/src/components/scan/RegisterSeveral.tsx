import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Spinner, toast } from "@heroui/react";
import { Check, Radar } from "lucide-react";
import { Link } from "react-router-dom";
import { Trans, useTranslation } from "react-i18next";

import { ApiError, formatApiError } from "@/api/client";
import { createAppliance } from "@/api/endpoints/appliances";
import { createHost, deleteHost } from "@/api/endpoints/hosts";
import { createInterface } from "@/api/endpoints/interfaces";
import { listSites } from "@/api/endpoints/sites";
import type { Scan } from "@/api/schemas";
import { Segmented } from "@/components/common/Segmented";
import { tableHead } from "@/components/common/Section";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem, TextInput } from "@/components/ui/fields";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { locale } from "@/i18n";
import { cloudSiteIds } from "@/lib/gaps";
import { ERROR_TOAST_MS } from "@/lib/mutationErrors";
import { recordPath } from "@/lib/pageLinks";
import { offers, prefillOf, type FoundDevice } from "@/lib/scanFinds";
import { isPhone, useRowWindow } from "@/lib/useRowWindow";
import { cn } from "@/lib/utils";

import { ScannedNetwork } from "./ScannedNetwork";

const HOST_KINDS = ["physical", "virtual"] as const;
const KINDS = [...HOST_KINDS, "switch", "router", "ap"] as const;
type HostKind = (typeof HOST_KINDS)[number];
type Kind = (typeof KINDS)[number];
const isHost = (kind: Kind): kind is HostKind => kind === "physical" || kind === "virtual";
/** At a cloud site only a router of ours is an appliance with an address
 *  (#717), as in the appliance form. */
const CLOUD_KINDS: readonly Kind[] = [...HOST_KINDS, "router"];

const LEASES = ["dhcp", "reserved"] as const;

/** A device to register, as the person left it. */
interface Row {
  key: string;
  scan: Scan;
  /** What its own form would be filled in with. */
  found: FoundDevice;
  /** The address of an earlier row with its MAC: most likely one device. */
  sameAs: string | null;
  on: boolean;
  name: string;
  kind: Kind;
  addressing: FoundDevice["addressing"];
  state: "waiting" | "running" | "registered" | "refused";
  /** Why it was refused. */
  reason: string | null;
  /** A host saved without its interface, that couldn't be deleted. `unsure`:
   *  the answer about the interface was lost, so it may have it. */
  left: { id: string; unsure: boolean } | null;
}

function rowsOf(scans: Scan[]): Row[] {
  const byMac = new Map<string, string>();
  return scans.flatMap((scan) =>
    scan.findings.filter((f) => offers(f) === "register").map((f): Row => {
      const found = prefillOf(f, scan);
      const sameAs = (found.mac && byMac.get(found.mac)) || null;
      if (found.mac && !sameAs) byMac.set(found.mac, found.seenAt);
      return {
        key: `${scan.network_id} ${found.seenAt}`,
        scan,
        found,
        sameAs,
        on: !!found.hostname && !sameAs,
        name: found.hostname,
        kind: found.virtual ? "virtual" : "physical",
        addressing: found.addressing,
        state: "waiting",
        reason: null,
        left: null,
      };
    })
  );
}

/** A host was saved, its interface refused, and it couldn't be deleted. */
class HostLeft extends Error {
  constructor(readonly hostId: string, readonly cause: unknown) {
    super();
  }
}

/** What the forms save for the same values: one appliance, or a host and its
 *  interface. */
async function register({ found, name, kind, addressing }: Row, atCloud: boolean): Promise<void> {
  const mac = found.mac;
  if (!isHost(kind)) {
    await createAppliance({
      kind,
      name: name.trim(),
      site_id: found.site_id,
      management_network_id: found.network_id,
      management_ip: found.ip,
      management_mac: mac,
      virtual: kind !== "ap" && (atCloud || found.virtual),
      wifi_ids: [],
    });
    return;
  }
  const host = await createHost({ hostname: name.trim(), kind, label_ids: [] });
  try {
    await createInterface({
      host_id: host.id,
      network_id: found.network_id,
      addressing,
      ip: addressing === "dhcp" ? null : found.seenAt,
      mac,
      tagged: false,
    });
  } catch (err) {
    // Left there, a second try would make another one.
    await deleteHost(host.id).catch((e) => {
      if (!(e instanceof ApiError && e.status === 404)) throw new HostLeft(host.id, err);
    });
    throw err;
  }
}

/** Nobody answered, or the session is over: the next row would fail too. */
const isCutOff = (err: unknown) => err instanceof ApiError && [0, 401, 502, 503, 504].includes(err.status);

/** Rows this heavy (three fields each) are drawn a screenful at a time sooner
 *  than a list of text. */
const DRAWN_WHOLE = 40;
const COLUMNS =
  "grid grid-cols-[20px_minmax(0,1fr)] items-center gap-x-4 px-3.5 min-[900px]:grid-cols-[20px_124px_minmax(0,1fr)_minmax(0,1fr)_156px_160px]";

/** Every device of these scans that nobody recorded, in one window (#595):
 *  what each is, and one press for all of the ticked ones. One after the other,
 *  so that a name or an address a row takes is refused to the next. */
export function RegisterSeveral({ scans, onClose }: { scans: Scan[]; onClose: () => void }) {
  const { t } = useTranslation(["scan", "common", "appliances"]);
  const queryClient = useQueryClient();
  const sitesQ = useQuery({ queryKey: ["sites"], queryFn: listSites });
  const cloudSites = useMemo(() => cloudSiteIds(sitesQ.data), [sitesQ.data]);
  // What a row can be, and how it is saved, depends on its site: nothing is
  // sent before the sites are read, and until then a row offers the least.
  const sitesRead = !!sitesQ.data;

  // As they were when asked: a scan read again must not touch what was typed.
  const [rows, setRows] = useState(() => rowsOf(scans));
  const change = useCallback(
    (key: string, patch: Partial<Row>) => setRows((all) => all.map((r) => (r.key === key ? { ...r, ...patch } : r))),
    []
  );

  const [at, setAt] = useState({ n: 0, total: 0 });
  const [stopping, setStopping] = useState(false);
  const [outcome, setOutcome] = useState<string | null>(null);
  const stop = useRef(false);
  const gone = useRef(false);
  useEffect(() => {
    stop.current = gone.current = false;
    // Gone from the page while it runs: the row in hand is finished.
    return () => {
      stop.current = gone.current = true;
    };
  }, []);

  const closeRef = useRef<HTMLButtonElement>(null);
  const run = useMutation({
    mutationFn: async (queue: Row[]) => {
      const refused = new Set<string>();
      let tried = 0;
      for (const row of queue) {
        if (stop.current) break;
        setAt({ n: ++tried, total: queue.length });
        change(row.key, { state: "running", reason: null });
        let after: Partial<Row> = { state: "registered" };
        let cutOff = false;
        try {
          await register(row, cloudSites.has(row.found.site_id));
        } catch (err) {
          const left = err instanceof HostLeft ? err : null;
          const why = left ? left.cause : err;
          // Hosts may share a name, appliances may not.
          const reason = formatApiError(why, { conflict: t("appliances:form.conflict") });
          after = { state: "refused", reason, left: left && { id: left.hostId, unsure: isCutOff(why) }, on: !left };
          // Nobody would know of that host: its row went with the window.
          if (left && gone.current) {
            const values = { name: row.name.trim(), ip: row.found.seenAt };
            toast.danger(t(isCutOff(why) ? "several.leftUnseenUnsure" : "several.leftUnseen", values), { timeout: ERROR_TOAST_MS });
          }
          refused.add(row.key);
          cutOff = isCutOff(why);
        }
        change(row.key, after);
        if (cutOff) break;
      }
      return { registered: tried - refused.size, refused, notTried: new Set(queue.slice(tried).map((r) => r.key)) };
    },
    // Pending until the finds are read again, without the ones registered.
    onSettled: () => {
      for (const key of ["interfaces", "hosts", "appliances", "sites"]) void queryClient.invalidateQueries({ queryKey: [key] });
      return queryClient.invalidateQueries({ queryKey: ["networks"] });
    },
  });

  const picked = rows.filter((r) => r.on);
  const start = async () => {
    stop.current = false;
    setStopping(false);
    setOutcome(null);
    const { registered, refused, notTried } = await run.mutateAsync(picked);
    // A host an earlier press left behind stays named until the window closes.
    const leftBefore = rows.some((r) => r.left);
    if (refused.size + notTried.size === 0 && !leftBefore) return onClose();
    setRows((all) => all.filter((r) => refused.has(r.key) || notTried.has(r.key) || r.left));
    setOutcome(
      [
        t("several.registered", { count: registered }),
        refused.size > 0 && t("several.refused", { count: refused.size }),
        notTried.size > 0 && t("several.notTried", { count: notTried.size }),
      ]
        .filter(Boolean)
        .join(" · ")
    );
  };
  const askToStop = () => {
    stop.current = true;
    setStopping(true);
  };
  const running = run.isPending;
  // Only hosts left behind: nothing to press again, and the button goes.
  const nothingLeft = outcome !== null && rows.every((r) => r.left);
  useEffect(() => {
    if (nothingLeft) closeRef.current?.focus();
  }, [nothingLeft]);

  // A MAC listed twice is ticked by hand only: two records of one device are
  // more work to undo than one to add.
  const inAll = (r: Row) => !!r.name.trim() && !r.left && !r.sameAs;
  const named = rows.filter(inAll);
  const allOn = named.length > 0 && named.every((r) => r.on);

  // Each network's name, then its rows.
  const items = useMemo(
    () => rows.flatMap((row, i): (Scan | Row)[] => (rows[i - 1]?.scan === row.scan ? [row] : [row.scan, row])),
    [rows]
  );
  const keys = useMemo(() => items.map((x) => ("key" in x ? x.key : x.network_id)), [items]);
  const listRef = useRef<HTMLUListElement>(null);
  const estimate = useCallback((i: number) => ("key" in items[i] ? (isPhone() ? 228 : 65) : 37), [items]);
  const { rows: drawn, after, windowed, rowRef, onFocus } = useRowWindow({ keys, estimate, listRef, above: DRAWN_WHOLE });

  return (
    <Modal
      isOpen
      size="xl"
      // Not by accident while it runs; the close button stops it.
      isDismissable={!running}
      isKeyboardDismissDisabled={running}
      onOpenChange={(open) => {
        if (!open) (running ? askToStop : onClose)();
      }}
    >
      <ModalHeader icon={Radar} title={t("several.title")} context={t("several.context")} />
      <ModalBody className="gap-0 py-4">
        <div className={cn(COLUMNS, "pb-2")}>
          <input
            type="checkbox"
            className="size-4 accent-primary"
            aria-label={t("several.all")}
            ref={(el) => {
              if (el) el.indeterminate = !allOn && named.some((r) => r.on);
            }}
            checked={allOn}
            disabled={running || named.length === 0}
            onChange={() => setRows((all) => all.map((r) => (inAll(r) ? { ...r, on: !allOn } : r)))}
          />
          <span aria-hidden className="text-[13px] text-default-500 min-[900px]:hidden">{t("several.all")}</span>
          {[t("common:fields.address"), t("several.seenAs"), t("common:fields.name"), t("several.kind"), t("several.addressing")].map((head) => (
            <span key={head} aria-hidden className={cn(tableHead, "hidden min-[900px]:block")}>{head}</span>
          ))}
        </div>
        <ul
          ref={listRef}
          onFocus={onFocus}
          className={cn("shrink-0 divide-y divide-foreground/[0.06] overflow-hidden rounded-2xl border border-foreground/[0.06]", windowed && "[overflow-anchor:none]")}
        >
          {drawn.map(({ index, gap }) => {
            const item = items[index];
            const place = {
              ref: rowRef,
              "data-index": index,
              "aria-posinset": windowed ? index + 1 : undefined,
              "aria-setsize": windowed ? items.length : undefined,
            };
            return (
              <Fragment key={keys[index]}>
                {gap > 0 && <li aria-hidden style={{ height: gap }} />}
                {"key" in item ? (
                  <li {...place}>
                    <DeviceRow row={item} atCloud={!sitesRead || cloudSites.has(item.found.site_id)} running={running} onChange={change} />
                  </li>
                ) : (
                  <li {...place} className="bg-foreground/[0.025] px-3.5 py-2 text-xs text-default-400">
                    <span className="mr-2 font-mono text-foreground">{item.subnet}</span>
                    <ScannedNetwork scan={item} />
                  </li>
                )}
              </Fragment>
            );
          })}
          {after > 0 && <li aria-hidden style={{ height: after }} />}
        </ul>
      </ModalBody>
      <ModalFooter className="flex-wrap items-center">
        <p role="status" className="mr-auto text-[13px] text-default-500 max-sm:w-full">
          {running ? (
            stopping && t("several.stopping")
          ) : !sitesRead && sitesQ.isError ? (
            <>
              {t("several.sitesError")}{" "}
              <button type="button" className="text-link hover:underline" onClick={() => void sitesQ.refetch()}>
                {t("common:actions.retry")}
              </button>
            </>
          ) : (
            outcome
          )}
        </p>
        <Button ref={closeRef} variant="outline" onPress={running ? askToStop : onClose}>
          {t(running ? "several.stop" : outcome === null ? "common:actions.cancel" : "common:actions.close")}
        </Button>
        {!nothingLeft && (
          <Button isLoading={running} isDisabled={!running && (!sitesRead || picked.length === 0)} onPress={() => void start()}>
            {running
              ? t("several.running", { n: at.n.toLocaleString(locale()), total: at.total.toLocaleString(locale()) })
              : t("several.submit", { count: picked.length })}
          </Button>
        )}
      </ModalFooter>
    </Modal>
  );
}

const DeviceRow = memo(function DeviceRow({
  row,
  atCloud,
  running,
  onChange,
}: {
  row: Row;
  atCloud: boolean;
  running: boolean;
  onChange: (key: string, patch: Partial<Row>) => void;
}) {
  const { t } = useTranslation(["scan", "hosts", "appliances"]);
  const { found, name, kind, on, left } = row;
  const ip = found.seenAt;
  const label = (k: Kind) =>
    k === "physical" ? t("several.physicalHost") : k === "virtual" ? t("several.virtualHost") : t(`appliances:form.kind.${k}`);
  const locked = running || !!left;
  const off = !on || locked;
  return (
    <div className={cn(COLUMNS, "gap-y-2 py-3 text-[13px]")}>
      {row.state === "running" ? (
        // The button says it already.
        <span aria-hidden className="inline-flex"><Spinner size="sm" color="current" /></span>
      ) : row.state === "registered" ? (
        <Check size={16} aria-hidden className="text-success-fg" />
      ) : (
        <input
          type="checkbox"
          className="size-4 accent-primary"
          aria-label={t("several.which", { ip })}
          checked={on}
          disabled={locked || !name.trim()}
          onChange={(e) => onChange(row.key, { on: e.target.checked })}
        />
      )}
      <span className="font-mono tabular-nums">{ip}</span>
      <span className="min-w-0 break-words max-[899px]:col-start-2 max-[899px]:empty:hidden">
        {found.maker && <span className="block">{found.maker}</span>}
        {found.mac && <span className="block font-mono text-xs text-default-400">{found.mac}</span>}
        {row.sameAs && <span className="block text-xs text-warning">{t("several.sameMac", { ip: row.sameAs })}</span>}
      </span>
      <TextInput
        className="max-[899px]:col-start-2"
        aria-label={t("several.nameOf", { ip })}
        value={name}
        // Named, it is ticked, but for a MAC listed twice; with no name it can't be.
        onValueChange={(next) =>
          onChange(row.key, { name: next, ...(!next.trim() ? { on: false } : !name.trim() && !row.sameAs ? { on: true } : {}) })
        }
        placeholder={t("several.needsName")}
        maxLength={isHost(kind) ? 64 : 120}
        isDisabled={locked}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck="false"
      />
      <SelectInput
        className="max-[899px]:col-start-2"
        aria-label={t("several.kindOf", { ip })}
        value={kind}
        onChange={(k) => k && onChange(row.key, { kind: k as Kind })}
        isDisabled={off}
      >
        {(atCloud ? CLOUD_KINDS : KINDS).map((k) => (
          <SelectItem key={k} id={k} textValue={label(k)} />
        ))}
      </SelectInput>
      {isHost(kind) && found.inPool ? (
        <Segmented
          // One under the other where the words are too long for the column (Russian).
          className="h-auto! max-w-full flex-wrap rounded-[14px]! justify-self-start max-[899px]:col-start-2 [&>button]:h-[22px]"
          size="sm"
          label={t("several.leaseOf", { ip })}
          value={row.addressing === "reserved" ? "reserved" : "dhcp"}
          onChange={(addressing) => onChange(row.key, { addressing })}
          isDisabled={off}
          options={LEASES.map((id) => ({ id, label: t(`hosts:ifaceForm.lease.${id}.label`) }))}
        />
      ) : (
        <span className={cn("pl-1 max-[899px]:col-start-2", off && "opacity-50")}>
          {isHost(kind) ? t("hosts:ifaceForm.addressing.static.label") : t(found.ip ? "several.managementAddress" : "hosts:ifaceForm.addressing.none.label")}
        </span>
      )}
      {row.reason && (
        <p className="col-start-2 -col-end-1 break-words text-danger">
          {row.reason}
          {left && !running && (
            <span className="block text-foreground">
              <Trans
                t={t}
                i18nKey={left.unsure ? "several.leftUnsure" : "several.left"}
                values={{ name: name.trim() }}
                components={{ anchor: <Link to={recordPath({ kind: "host", id: left.id })} className="text-link hover:underline" /> }}
              />
            </span>
          )}
        </p>
      )}
    </div>
  );
});
