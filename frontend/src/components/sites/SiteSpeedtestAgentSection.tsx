import { useId } from "react";
import { Controller, useWatch, type Control } from "react-hook-form";
import { Check, ChevronDown, Copy, ExternalLink } from "lucide-react";

import type { SiteCreate } from "@/api/schemas";
import { useCopyOnClick } from "@/components/common/CopyableValue";
import { ToggleSwitch } from "@/components/ui/fields";
import { ModalSection } from "@/components/ui/Modal";
import { cn } from "@/lib/utils";

export const SPEEDTEST_README =
  "https://github.com/amaze-labs/IPMaze/blob/main/integrations/speedtest/README.md";

function CopyButton({ value, label }: { value: string; label: string }) {
  const { copied, copy } = useCopyOnClick(value);
  return (
    <button
      type="button"
      onClick={copy}
      aria-label={copied ? `${label} copied` : `Copy ${label}`}
      title={copied ? "Copied" : `Copy ${label}`}
      className="grid h-[22px] w-[22px] shrink-0 place-items-center rounded-md text-default-400 transition-colors hover:bg-content3 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50"
    >
      {copied ? <Check size={12} className="text-success" /> : <Copy size={12} />}
    </button>
  );
}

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
 * the copy button are `type="button"`, so neither submits it.
 */
export function SiteSpeedtestAgentSection({
  siteId,
  control,
  open,
  onOpenChange,
}: {
  siteId: string;
  control: Control<SiteCreate>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const bodyId = useId();
  const expected = useWatch({ control, name: "speedtest_expected" }) ?? false;
  const env = `IPMAZE_URL=${window.location.origin}\nIPMAZE_SITE_ID=${siteId}\nIPMAZE_TOKEN=ipmz_…`;

  return (
    <ModalSection
      title={
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => onOpenChange(!open)}
          className="-mx-1 inline-flex items-center gap-1.5 rounded-md px-1 uppercase transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50"
        >
          <ChevronDown size={12} aria-hidden className={cn("transition-transform", !open && "-rotate-90")} />
          Speedtest agent
        </button>
      }
      right={
        !open && expected ? <span className="text-xs text-default-400">Warns when no agent reports</span> : undefined
      }
    >
      {open && (
        <div id={bodyId} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <p className="text-xs text-default-400">
              Optional. Run the <span className="font-mono">ipmaze-speedtest</span> sidecar on this site's network with
              a static API token from Settings, and the site gets its link speed, ping and public IP:
            </p>
            <div className="flex items-start gap-1 rounded-lg bg-content2/70 px-2.5 py-1.5">
              <pre className="min-w-0 flex-1 overflow-x-auto font-mono text-[11.5px] leading-relaxed text-default-500">
                {env}
              </pre>
              <CopyButton value={env} label="agent environment" />
            </div>
            <a
              href={SPEEDTEST_README}
              target="_blank"
              rel="noreferrer"
              className="inline-flex w-fit items-center gap-1 text-xs text-link underline-offset-2 hover:underline"
            >
              Set-up guide <ExternalLink size={11} aria-hidden />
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
                  <span className="text-sm font-medium">Warn me when no agent reports here</span>
                  <span className="text-xs text-default-400">
                    Flags the site when it has no speedtest, or none in the last 2 hours.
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
