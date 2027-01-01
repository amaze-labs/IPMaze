import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";

import { SCANS_KEY } from "@/api/endpoints/scans";
import type { Scan, ScanFinding, ScanParty } from "@/api/schemas";
import { useSiteAccess } from "@/auth/siteAccess";
import { HiddenEnd } from "@/components/common/HiddenEnd";
import { Button, buttonClass } from "@/components/ui/Button";
import i18n, { locale } from "@/i18n";
import { hides } from "@/lib/hidden";
import { canIgnore, devicesOf, isHiddenDevice, isPoolUnknown, makerOf, offers, partyPath, scanOf, shortIp } from "@/lib/scanFinds";
import { isPhone, useRowWindow } from "@/lib/useRowWindow";

import { IgnoreDialog } from "./IgnoreDialog";
import type { Registering } from "./RegisterDevice";
import { UpdateAddressDialog } from "./UpdateAddressDialog";
import { useCorrection } from "./useCorrection";

const listed = (names: string[]) => new Intl.ListFormat(locale(), { type: "conjunction" }).format(names);
const namesOf = (devices: ScanParty[]) => listed(devices.flatMap((d) => d.name ?? []));

/** What the scan saw of a device: the name it gives itself, its maker, its MAC. */
const seenAs = (f: ScanFinding) => [f.name, makerOf(f), ...f.macs.map((m) => m.mac)].filter(Boolean).join(" · ");

/** The difference, and in the lines under it what is recorded instead. */
function wording(f: ScanFinding, poolApart: boolean): { what: string; details: string[] } {
  const t = i18n.getFixedT(null, "scan");
  const said = (what: string, ...details: (string | null | false)[]) => ({ what, details: details.filter((d) => !!d) as string[] });
  switch (f.kind) {
    case "reserved_in_use": {
      const note = f.owner?.name;
      // With no id it is a public address that nobody has, not a reservation.
      if (!f.owner?.id) return said(t("what.publicInUse"), note ? t("detail.onNobodyFor", { note }) : t("detail.onNobody"));
      return said(t("what.reservedInUse"), !!note && t("detail.reserved", { note }));
    }
    case "mac_missing":
      return said(t("what.macMissing"), f.macs.map((m) => [m.mac, m.vendor].filter(Boolean).join(" · ")).join(", "));
    case "address_changed": {
      const ip = f.recorded.map((r) => shortIp(r, f.ip)).join(", ");
      return said(t("what.addressChanged"), !!ip && t(f.pool === "inside" && !f.recorded_in_pool ? "detail.recordedAtNowInPool" : "detail.recordedAt", { ip }));
    }
    case "additional_address":
      return said(t("what.additionalAddress"), t("detail.additional"));
    case "address_not_recorded":
      return said(t("what.addressNotRecorded"), t(f.devices.length + (isHiddenDevice(f) ? 1 : 0) > 1 ? "detail.sharedMac" : "detail.noAddress"));
    case "different_device":
      return said(
        t("what.differentDevice"),
        t("detail.seen", { who: hides(f, "devices") ? [i18n.t("common:cantSee"), seenAs(f)].filter(Boolean).join(" · ") : namesOf(f.devices) || seenAs(f) }),
      );
    case "ip_conflict": {
      const others = f.owner ? listed([...f.devices.flatMap((d) => d.name ?? []), ...(hides(f, "devices") ? [i18n.t("common:cantSee")] : [])]) : "";
      return said(
        t("what.ipConflict"),
        t("detail.conflict", { count: f.macs.length, macs: f.macs.map((m) => m.mac).join(", ") }),
        !!others && t("detail.conflictWith", { names: others }),
        f.owner?.kind === "gateway" && t("detail.gateway"),
        f.owner?.kind === "reservation" && !!f.owner.name && t("detail.reserved", { note: f.owner.name }),
      );
    }
    default:
      return said(t("what.notRecorded"), !poolApart && isPoolUnknown(f) && t("detail.inPool"), f.port !== null && t("detail.port", { port: f.port }));
  }
}

/** Who a finding is about: the recorded devices, each a link to its page, else
 *  what the scan saw of an unknown one. */
function Who({ f }: { f: ScanFinding }) {
  const { t } = useTranslation("scan");
  const devices = devicesOf(f);
  const hidden = isHiddenDevice(f);
  if (devices.length > 0 || hidden) {
    return (
      <>
        {devices.map((d, i) => {
          const path = partyPath(d);
          return (
            <Fragment key={d.id ?? i}>
              {i > 0 && ", "}
              {path ? <Link to={path} className="font-mono hover:text-link">{d.name}</Link> : d.name}
            </Fragment>
          );
        })}
        {devices.length > 0 && hidden && ", "}
        {hidden && <HiddenEnd />}
      </>
    );
  }
  if (f.kind === "ip_conflict") return <span className="text-default-500">{t("seen.several")}</span>;
  const maker = makerOf(f);
  if (!f.name && !maker) {
    return f.macs.length > 0 ? (
      <span className="font-mono text-default-500">{f.macs.map((m) => m.mac).join(", ")}</span>
    ) : (
      <span className="italic text-default-400">{t("seen.nameless")}</span>
    );
  }
  return (
    <>
      {/* Its own word for itself, not a recorded name. */}
      {f.name && <span className="font-mono italic text-default-500">{f.name}</span>}
      {f.name && maker && <span className="text-default-400"> · </span>}
      {maker && <span className="text-default-400">{maker}</span>}
    </>
  );
}

const keyOf = (f: ScanFinding) => `${f.kind} ${f.ip}`;

/** A row's height before it is measured: on a phone it takes two lines. */
const ROW_HEIGHT = 53;
const PHONE_ROW_HEIGHT = 78;

/**
 * What a scan found on one network, a row each: the address, who is there, how
 * it differs from what is recorded, and what can be done about it. No box of
 * its own: the page has one. The first scan of a /20 nobody recorded finds
 * thousands: they are drawn a screenful at a time (#615).
 */
export function FindRows({
  finds,
  scan,
  canWrite,
  onRegister,
  headingRef,
  poolApart = true,
  windowAbove,
}: {
  finds: ScanFinding[];
  scan: Scan;
  canWrite: boolean;
  /** Opens `RegisterDevice`, which the page has: a list goes with its last row. */
  onRegister: (registering: Registering) => void;
  /** Takes the focus when the row that had it goes and none comes after. */
  headingRef: RefObject<HTMLElement | null>;
  /** The DHCP pool's unknown devices are a list of their own, under its name;
   *  false: each row says it. */
  poolApart?: boolean;
  /** `useRowWindow`'s `above`, for a page with a list per network. */
  windowAbove?: number;
}) {
  const listRef = useRef<HTMLUListElement>(null);
  const keys = useMemo(() => finds.map(keyOf), [finds]);
  const estimate = useCallback(() => (isPhone() ? PHONE_ROW_HEIGHT : ROW_HEIGHT), []);
  const { rows, after, windowed, rowRef, onFocus } = useRowWindow({ keys, estimate, listRef, above: windowAbove });

  // `from`: the keys of its row and of those below, for the focus to go on.
  const [ignoring, setIgnoring] = useState<{ find: ScanFinding; from: string[] } | null>(null);
  const [updating, setUpdating] = useState<{ find: ScanFinding; from: string[] } | null>(null);
  const leaving = useRef<{ from: string[]; reading: boolean } | null>(null);
  const leaveFrom = (from: string[]) => {
    leaving.current = { from, reading: false };
  };
  const queryClient = useQueryClient();
  const reading = useIsFetching({ queryKey: SCANS_KEY }) > 0;
  // A device ignored or put right goes when the list is read again, and its button with
  // the focus: the next row's takes it, unless it has moved on by itself. Not a
  // layout effect: a dialog closing in the same render still holds the page.
  useEffect(() => {
    if (!leaving.current) return;
    const { from } = leaving.current;
    if (keys.includes(from[0])) {
      // Saved, and still listed once the scans were read again: it stays, and
      // a later one that takes it must not move the focus. Asked of the cache:
      // the new list is drawn after `reading` ends.
      if (reading) leaving.current.reading = true;
      else if (leaving.current.reading) {
        const scans = queryClient.getQueryData<Scan[]>(SCANS_KEY);
        if (scanOf(scans, scan.network_id)?.findings.some((f) => keyOf(f) === from[0])) leaving.current = null;
      }
      return;
    }
    leaving.current = null;
    if (document.activeElement !== document.body) return;
    const below = new Set(from);
    for (const row of listRef.current?.querySelectorAll<HTMLElement>("[data-index]") ?? []) {
      // A row ends with its buttons, Ignore the last of them.
      const button = row.lastElementChild?.lastElementChild;
      if (button instanceof HTMLElement && below.has(keys[Number(row.dataset.index)])) return button.focus();
    }
    headingRef.current?.focus({ preventScroll: true });
  });
  // The last row takes the list with it.
  useEffect(
    () => () => {
      if (leaving.current && document.activeElement === document.body) headingRef.current?.focus({ preventScroll: true });
    },
    [headingRef]
  );

  return (
    <>
      <ul ref={listRef} onFocus={onFocus} className={`divide-y divide-foreground/[0.06] ${windowed ? "[overflow-anchor:none]" : ""}`}>
        {rows.map(({ index, gap }) => (
          <Fragment key={keys[index]}>
            {gap > 0 && <li aria-hidden style={{ height: gap }} />}
            <FindRow
              f={finds[index]}
              poolApart={poolApart}
              canWrite={canWrite}
              onIgnore={() => setIgnoring({ find: finds[index], from: keys.slice(index) })}
              onUpdateAddress={() => setUpdating({ find: finds[index], from: keys.slice(index) })}
              onRegister={() => onRegister({ find: finds[index], scan, onSaved: () => leaveFrom(keys.slice(index)) })}
              onCorrected={() => leaveFrom(keys.slice(index))}
              index={index}
              total={windowed ? finds.length : undefined}
              rowRef={rowRef}
            />
          </Fragment>
        ))}
        {after > 0 && <li aria-hidden style={{ height: after }} />}
      </ul>
      {ignoring && (
        <IgnoreDialog
          find={ignoring.find}
          scan={scan}
          onIgnored={() => leaveFrom(ignoring.from)}
          onClose={() => setIgnoring(null)}
        />
      )}
      {updating && (
        <UpdateAddressDialog find={updating.find} onSaved={() => leaveFrom(updating.from)} onClose={() => setUpdating(null)} />
      )}
    </>
  );
}

function FindRow({
  f,
  poolApart,
  canWrite,
  onIgnore,
  onRegister,
  onUpdateAddress,
  onCorrected,
  index,
  total,
  rowRef,
}: {
  f: ScanFinding;
  poolApart: boolean;
  canWrite: boolean;
  onIgnore: () => void;
  onRegister: () => void;
  onUpdateAddress: () => void;
  /** The record is right: the row goes when the list is read again. */
  onCorrected: () => void;
  /** What `useRowWindow` asks of a row; `total` only while some are left out,
   *  for a screen reader to say which of how many this is. */
  index: number;
  total?: number;
  rowRef?: (el: Element | null) => void;
}) {
  const { t } = useTranslation(["scan", "common"]);
  const { what, details } = wording(f, poolApart);
  const device = devicesOf(f)[0];
  // A record also used where this access doesn't see isn't theirs to correct
  // (#742). An interface they see is.
  const { canChange } = useSiteAccess();
  const offer = f.fix && f.fix.kind !== "interface" && !canChange(f.fix.appliance_id ?? f.fix.id) ? "open" : offers(f);
  const path = offer === "open" ? partyPath(device) : null;
  const correction = useCorrection(f, onCorrected);
  const to = f.ip && shortIp(f.ip, f.recorded[0] ?? null);
  return (
    <li
      ref={rowRef}
      data-index={index}
      aria-posinset={total && index + 1}
      aria-setsize={total}
      className="flex min-h-12 flex-wrap items-center gap-x-4 gap-y-1.5 px-3.5 py-2 text-[13px]"
    >
      <span className="w-[104px] shrink-0 font-mono tabular-nums">{f.ip}</span>
      <span className="min-w-0 flex-1 basis-[150px] break-words"><Who f={f} /></span>
      <span className="min-w-0 flex-1 basis-[190px]">
        {what}
        {details.map((d) => (
          <span key={d} className="block break-words text-xs text-default-400">{d}</span>
        ))}
      </span>
      <span className="ml-auto flex shrink-0 justify-end gap-1.5 sm:min-w-[190px]">
        {path && (
          <Link to={path} aria-label={t("open", { name: device.name })} className={buttonClass({ variant: "outline", size: "sm" })}>
            {t("common:actions.open")}
          </Link>
        )}
        {canWrite && offer === "register" && (
          <Button variant="outline" size="sm" aria-label={t("registerWhich", { ip: f.ip })} onPress={onRegister}>
            {t("register")}
          </Button>
        )}
        {canWrite && offer === "add-mac" && (
          <Button
            variant="outline"
            size="sm"
            aria-label={t("addMacWhich", { name: device.name })}
            isLoading={correction.isPending}
            onPress={() => correction.mutate({ mac: f.macs[0].mac })}
          >
            {t("addMac")}
          </Button>
        )}
        {canWrite && offer === "change" && (
          <Button
            variant="outline"
            size="sm"
            aria-label={t("changeWhich", { ip: to, name: device.name })}
            isLoading={correction.isPending}
            onPress={() => correction.mutate({ ip: f.ip! })}
          >
            {t("change", { ip: to })}
          </Button>
        )}
        {canWrite && offer === "update-address" && (
          <Button variant="outline" size="sm" aria-label={t("update.which", { name: device.name })} onPress={onUpdateAddress}>
            {t("update.button")}
          </Button>
        )}
        {canWrite && canIgnore(f) && (
          <Button variant="ghost" size="sm" aria-label={t("ignore.title", { ip: f.ip })} onPress={onIgnore}>
            {t("ignore.button")}
          </Button>
        )}
      </span>
    </li>
  );
}
