import { Popover } from "@heroui/react";
import { SquareTerminal } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { SshConnectInfo } from "@/api/schemas";
import { CopyableBlock } from "@/components/common/CopyableValue";
import { Button } from "@/components/ui/Button";
import { Tooltip } from "@/components/ui/Tooltip";

/** The `ssh` command of a host, one click away (#618). The backend makes it,
 *  or says why there is none. Not a write: a viewer has it too. */
export function SshConnect({ ssh, className }: { ssh: SshConnectInfo; className?: string }) {
  const { t } = useTranslation("hosts");
  const label = t("detail.ssh.button");

  if (!ssh.command) {
    return (
      <Tooltip
        content={t(`detail.ssh.unavailable.${ssh.unavailable ?? "no_options"}`)}
        delay={200}
        className={className}
        contentClassName="max-w-xs text-xs"
        // The disabled button takes no focus: its wrapper does, and says the reason.
        triggerProps={{ "aria-label": label, "aria-disabled": true }}
      >
        <Button variant="outline" size="sm" isDisabled startContent={<SquareTerminal size={13} />}>
          {label}
        </Button>
      </Tooltip>
    );
  }

  return (
    <Popover>
      <Button variant="outline" size="sm" className={className} startContent={<SquareTerminal size={13} />}>
        {label}
      </Button>
      <Popover.Content
        placement="bottom end"
        className="w-96 max-w-[calc(100vw-2rem)] rounded-large border border-foreground/[0.08] bg-content2/95 backdrop-blur-xl"
      >
        <Popover.Dialog className="flex flex-col gap-2.5 p-3">
          <Popover.Heading className="text-sm font-medium">{t("detail.ssh.title")}</Popover.Heading>
          <CopyableBlock
            value={ssh.command}
            kind={t("detail.ssh.copyKind")}
            className="rounded-lg border border-foreground/[0.08] bg-foreground/[0.04] py-2 pl-2.5 pr-8"
          >
            <code className="block whitespace-pre-wrap break-words font-mono text-xs leading-relaxed">{ssh.command}</code>
          </CopyableBlock>
          {ssh.url && (
            <a href={ssh.url} className="self-start text-xs text-link hover:underline">
              {t("detail.ssh.openInTerminal")}
            </a>
          )}
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  );
}
