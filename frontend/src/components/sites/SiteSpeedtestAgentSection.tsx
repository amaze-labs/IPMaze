import { useId } from "react";
import { Controller, useWatch, type Control } from "react-hook-form";
import { ChevronDown, ExternalLink, Gauge } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import type { SiteCreate } from "@/api/schemas";
import { CopyableBlock } from "@/components/common/CopyableValue";
import { ToggleSwitch } from "@/components/ui/fields";
import { ModalSection } from "@/components/ui/Modal";
import { cn } from "@/lib/utils";

const SPEEDTEST_README =
  "https://github.com/amaze-labs/IPMaze/blob/main/integrations/speedtest/README.md";

/**
 * The site editor's "Speedtest agent" section (#190, edit mode only — the
 * env block needs the site's id). The agent is optional and transparent:
 * nothing on the site page asks for it, so its set-up lives here, collapsed
 * by default behind a disclosure button in the heading row — the prefilled
 * `IPMAZE_URL` / `IPMAZE_SITE_ID` / `IPMAZE_TOKEN` block, the README, and
 * the opt-in alert bound to `speedtest_expected`: on, a missing or stale
 * speedtest is a warning on the site (`speedtestAge`); off (the default),
 * the site just shows its history when there is one.
 *
 * Inside the site `<form>` (the switch is a form field); the disclosure and
 * the copyable block are `type="button"`, so neither submits it.
 */
export function SiteSpeedtestAgentSection({
  siteId,
  cloud,
  control,
  open,
  onOpenChange,
}: {
  siteId: string;
  cloud: boolean;
  control: Control<SiteCreate>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation("sites");
  const bodyId = useId();
  const expected = useWatch({ control, name: "speedtest_expected" }) ?? false;
  const env = `IPMAZE_URL=${window.location.origin}\nIPMAZE_SITE_ID=${siteId}\nIPMAZE_TOKEN=ipmz_…`;

  return (
    <ModalSection
      icon={Gauge}
      title={
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => onOpenChange(!open)}
          className="-mx-1 inline-flex items-center gap-1.5 rounded-md px-1 uppercase transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50"
        >
          <ChevronDown size={12} aria-hidden className={cn("transition-transform", !open && "-rotate-90")} />
          {t("agent.title")}
        </button>
      }
      right={
        !open && expected ? <span className="text-xs text-default-400">{t("agent.warnsSummary")}</span> : undefined
      }
    >
      {open && (
        <div id={bodyId} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <p className="text-xs text-default-400">
              <Trans t={t} i18nKey={cloud ? "agent.introCloud" : "agent.intro"} components={{ mono: <span className="font-mono" /> }} />
            </p>
            {/* The block copies itself, glyph in its corner (#205). */}
            <CopyableBlock value={env} kind={t("agent.copyKind")} className="rounded-lg bg-content2/70 py-1.5 pl-2.5 pr-8 hover:bg-content2">
              <pre className="overflow-x-auto font-mono text-[11.5px] leading-relaxed text-default-500">{env}</pre>
            </CopyableBlock>
            <a
              href={SPEEDTEST_README}
              target="_blank"
              rel="noreferrer"
              className="inline-flex w-fit items-center gap-1 text-xs text-link underline-offset-2 hover:underline"
            >
              {t("agent.guide")} <ExternalLink size={11} aria-hidden />
            </a>
          </div>

          <Controller
            control={control}
            name="speedtest_expected"
            render={({ field }) => (
              // The text is the switch's own label: it names it and takes
              // the click.
              <ToggleSwitch isSelected={field.value ?? false} onValueChange={field.onChange} className="py-1">
                <span className="ml-1 flex min-w-0 flex-col">
                  <span className="text-sm font-medium">{t("agent.warnLabel")}</span>
                  <span className="text-xs text-default-400">
                    {t("agent.warnHint")}
                  </span>
                </span>
              </ToggleSwitch>
            )}
          />
        </div>
      )}
    </ModalSection>
  );
}
