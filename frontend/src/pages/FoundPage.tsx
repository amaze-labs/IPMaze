/**
 * `/found` (#595): what the last scan of every network found that differs from
 * what is recorded, a section per network with something to say. No sidebar
 * item: the Home links here while there is something to list. The ignored
 * devices and what is about one scan are on the network's page.
 */
import { memo, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Spinner } from "@heroui/react";
import { CircleCheck, RefreshCw } from "lucide-react";

import type { Scan } from "@/api/schemas";
import { useSiteAccess } from "@/auth/siteAccess";
import { EmptyState } from "@/components/common/EmptyState";
import { NoSiteAccess } from "@/components/common/NoSiteAccess";
import { Section } from "@/components/common/Section";
import { FindRows } from "@/components/scan/FindRows";
import { RegisterDevice, type Registering } from "@/components/scan/RegisterDevice";
import { RegisterSeveral } from "@/components/scan/RegisterSeveral";
import { LastScan, Notices } from "@/components/scan/ScanFinds";
import { ScannedNetwork } from "@/components/scan/ScannedNetwork";
import { Button } from "@/components/ui/Button";
import { locale } from "@/i18n";
import { usePageTitle } from "@/lib/pageTitle";
import { isNotice, offers } from "@/lib/scanFinds";
import { WINDOW_ABOVE } from "@/lib/useRowWindow";
import { useScans } from "@/lib/useScans";

const toRegister = (scan: Scan) => scan.findings.filter((f) => offers(f) === "register").length;

export function FoundPage() {
  const { t } = useTranslation(["scan", "common"]);
  usePageTitle(t("title"));
  const { canAdd: canWrite, siteless } = useSiteAccess();
  const { scans, error, isLoading, refetch } = useScans();
  const [registering, setRegistering] = useState<Registering | null>(null);
  const [several, setSeveral] = useState<Scan[] | null>(null);

  const listed = useMemo(() => (scans ?? []).filter((s) => s.findings.length > 0), [scans]);
  const registrable = useMemo(() => listed.filter((s) => toRegister(s) > 0), [listed]);
  const count = listed.reduce((n, s) => n + s.differences, 0);

  // The button that opened the window may be gone with the last device: once
  // the window has tried to give the focus back, the heading takes it.
  const headingRef = useRef<HTMLHeadingElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (several || !wasOpen.current) {
      wasOpen.current = !!several;
      return;
    }
    wasOpen.current = false;
    const timer = setTimeout(() => {
      if (document.activeElement === document.body) headingRef.current?.focus({ preventScroll: true });
    }, 100);
    return () => clearTimeout(timer);
  }, [several]);

  if (siteless) return <NoSiteAccess />;
  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner color="accent" size="lg" />
      </div>
    );
  }
  return (
    <>
      {scans ? (
        <div className="flex animate-fade-in flex-col gap-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-0 flex-1 basis-60">
              <h1 ref={headingRef} tabIndex={-1} className="flex items-baseline gap-2 text-2xl font-semibold tracking-tight outline-none">
                {t("title")}
                <span className="font-mono text-sm font-normal tabular-nums text-default-400">{count.toLocaleString(locale())}</span>
              </h1>
              <p className="mt-1 text-sm text-default-400">{t("page.intro")}</p>
            </div>
            {canWrite && registrable.reduce((n, s) => n + toRegister(s), 0) > 1 && (
              <Button variant="outline" size="sm" onPress={() => setSeveral(registrable)}>
                {t("several.button")}
              </Button>
            )}
          </div>

          {listed.length === 0 ? (
            <EmptyState icon={<CircleCheck size={22} />} title={t(scans.length === 0 ? "page.noScan" : "nothing.differs")} />
          ) : (
            listed.map((scan) => (
              <NetworkFinds
                key={scan.network_id}
                scan={scan}
                canWrite={canWrite}
                // Of one network alone, where the page's button takes in others.
                several={canWrite && registrable.length > 1 && toRegister(scan) > 1}
                windowAbove={count > WINDOW_ABOVE ? 0 : WINDOW_ABOVE}
                pageHeadingRef={headingRef}
                onRegister={setRegistering}
                onRegisterSeveral={setSeveral}
              />
            ))
          )}
        </div>
      ) : (
        <EmptyState
          icon={<RefreshCw size={22} />}
          title={t("page.loadError")}
          description={error?.message}
          action={{ label: t("common:actions.retry"), icon: <RefreshCw size={14} />, onClick: () => refetch() }}
        />
      )}

      {/* Outside the list: one that can no longer be read must not take what
          was typed, or what a run said, with it. */}
      {registering && <RegisterDevice {...registering} onClose={() => setRegistering(null)} />}
      {several && <RegisterSeveral scans={several} onClose={() => setSeveral(null)} />}
    </>
  );
}

/** Memoised: a window that opens over the page doesn't draw its lists again. */
const NetworkFinds = memo(function NetworkFinds({
  scan,
  canWrite,
  several,
  windowAbove,
  pageHeadingRef,
  onRegister,
  onRegisterSeveral,
}: {
  scan: Scan;
  canWrite: boolean;
  several: boolean;
  windowAbove: number;
  pageHeadingRef: RefObject<HTMLElement | null>;
  onRegister: (registering: Registering) => void;
  onRegisterSeveral: (scans: Scan[]) => void;
}) {
  const { t } = useTranslation("scan");
  const finds = useMemo(() => scan.findings.filter((f) => !isNotice(f)), [scan.findings]);
  const linkRef = useRef<HTMLAnchorElement>(null);
  // The section goes with its last row: then the page's heading.
  const headingRef = useMemo(
    () => ({
      get current() {
        return linkRef.current ?? pageHeadingRef.current;
      },
    }),
    [pageHeadingRef]
  );
  return (
    <Section
      title={
        <span className="flex flex-wrap items-baseline gap-x-2 text-xs normal-case tracking-normal">
          <Link ref={linkRef} to={`/networks/${scan.network_id}`} className="font-mono text-foreground hover:text-link">
            {scan.subnet}
          </Link>
          <span><ScannedNetwork scan={scan} /></span>
        </span>
      }
      right={
        <>
          <LastScan scan={scan} />
          {several && (
            <>
              {" · "}
              <button
                type="button"
                aria-label={t("several.buttonOn", { subnet: scan.subnet })}
                className="text-link hover:underline"
                onClick={() => onRegisterSeveral([scan])}
              >
                {t("several.button")}
              </button>
            </>
          )}
        </>
      }
    >
      <Notices scan={scan} />
      {finds.length > 0 && (
        <div className="overflow-hidden rounded-2xl border border-foreground/[0.06]">
          <FindRows
            finds={finds}
            scan={scan}
            canWrite={canWrite}
            onRegister={onRegister}
            headingRef={headingRef}
            poolApart={false}
            windowAbove={windowAbove}
          />
        </div>
      )}
    </Section>
  );
});
