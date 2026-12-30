import { Fragment, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";

import type { Scan, ScanFinding, ScanParty } from "@/api/schemas";
import { Button, buttonClass } from "@/components/ui/Button";
import i18n, { locale } from "@/i18n";
import { canIgnore, devicesOf, makerOf, offers, partyPath, shortIp } from "@/lib/scanFinds";

import { IgnoreDialog } from "./IgnoreDialog";

const listed = (names: string[]) => new Intl.ListFormat(locale(), { type: "conjunction" }).format(names);
const namesOf = (devices: ScanParty[]) => listed(devices.flatMap((d) => d.name ?? []));

/** What the scan saw of a device: the name it gives itself, its maker, its MAC. */
const seenAs = (f: ScanFinding) => [f.name, makerOf(f), ...f.macs.map((m) => m.mac)].filter(Boolean).join(" · ");

/** The difference, and in the lines under it what is recorded instead. */
function wording(f: ScanFinding): { what: string; details: string[] } {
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
      return said(t("what.addressChanged"), t(f.pool === "inside" ? "detail.recordedAtNowInPool" : "detail.recordedAt", { ip }));
    }
    case "additional_address":
      return said(t("what.additionalAddress"), t("detail.additional"));
    case "address_not_recorded":
      return said(t("what.addressNotRecorded"), t(f.devices.length > 1 ? "detail.sharedMac" : "detail.noAddress"));
    case "different_device":
      return said(t("what.differentDevice"), t("detail.seen", { who: namesOf(f.devices) || seenAs(f) }));
    case "ip_conflict": {
      const others = f.owner ? namesOf(f.devices) : "";
      return said(
        t("what.ipConflict"),
        t("detail.conflict", { count: f.macs.length, macs: f.macs.map((m) => m.mac).join(", ") }),
        !!others && t("detail.conflictWith", { names: others }),
        f.owner?.kind === "gateway" && t("detail.gateway"),
        f.owner?.kind === "reservation" && !!f.owner.name && t("detail.reserved", { note: f.owner.name }),
      );
    }
    default:
      return said(t("what.notRecorded"), f.port !== null && t("detail.port", { port: f.port }));
  }
}

/** Who a finding is about: the recorded devices, each a link to its page, else
 *  what the scan saw of an unknown one. */
function Who({ f }: { f: ScanFinding }) {
  const { t } = useTranslation("scan");
  const devices = devicesOf(f);
  if (devices.length > 0) {
    return devices.map((d, i) => {
      const path = partyPath(d);
      return (
        <Fragment key={d.id ?? i}>
          {i > 0 && ", "}
          {path ? <Link to={path} className="font-mono hover:text-link">{d.name}</Link> : d.name}
        </Fragment>
      );
    });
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

/**
 * What a scan found on one network, a row each: the address, who is there, how
 * it differs from what is recorded, and what can be done about it. No box of
 * its own: the page has one.
 */
export function FindRows({ finds, scan, canWrite }: { finds: ScanFinding[]; scan: Scan; canWrite: boolean }) {
  const { t } = useTranslation(["scan", "common"]);
  const [ignoring, setIgnoring] = useState<ScanFinding | null>(null);
  return (
    <>
      <ul className="divide-y divide-foreground/[0.06]">
        {finds.map((f) => {
          const { what, details } = wording(f);
          const device = devicesOf(f)[0];
          const path = offers(f) === "open" ? partyPath(device) : null;
          return (
            <li key={`${f.kind} ${f.ip}`} className="flex min-h-12 flex-wrap items-center gap-x-4 gap-y-1.5 px-3.5 py-2 text-[13px]">
              <span className="w-[104px] shrink-0 font-mono tabular-nums">{f.ip}</span>
              <span className="min-w-0 flex-1 basis-[150px] break-words"><Who f={f} /></span>
              <span className="min-w-0 flex-1 basis-[190px]">
                {what}
                {details.map((d) => (
                  <span key={d} className="block break-words text-xs text-default-400">{d}</span>
                ))}
              </span>
              <span className="ml-auto flex shrink-0 justify-end gap-1.5 sm:w-[190px]">
                {path && (
                  <Link to={path} aria-label={t("open", { name: device.name })} className={buttonClass({ variant: "outline", size: "sm" })}>
                    {t("common:actions.open")}
                  </Link>
                )}
                {canWrite && canIgnore(f) && (
                  <Button variant="ghost" size="sm" aria-label={t("ignore.title", { ip: f.ip })} onPress={() => setIgnoring(f)}>
                    {t("ignore.button")}
                  </Button>
                )}
              </span>
            </li>
          );
        })}
      </ul>
      {ignoring && <IgnoreDialog find={ignoring} scan={scan} onClose={() => setIgnoring(null)} />}
    </>
  );
}
