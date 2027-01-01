import { Fragment } from "react";
import { ArrowRight, Cable, EthernetPort, Globe, HdmiPort, Plug, PlugZap, Shield } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import type { InLineKind, InLinePass, PathStep } from "@/api/schemas";
import { PeerLink } from "@/components/appliances/PortInspector";
import { HiddenEnd } from "@/components/common/HiddenEnd";
import { Chip } from "@/components/common/Chip";
import i18n from "@/i18n";
import { nodeText, passNodes, stepText, type PassNode } from "@/lib/inLine";
import { cn } from "@/lib/utils";

export const IN_LINE_ICON = {
  patch_panel: EthernetPort,
  wall_socket: Plug,
  poe_injector: PlugZap,
  surge_protector: Shield,
  modem: HdmiPort,
  ont: Cable,
} as const satisfies Record<InLineKind, unknown>;

export const inLineKind = (k: InLineKind) => i18n.t(`inLine:kind.${k}`);
export const inLineKinds = (k: InLineKind) => i18n.t(`inLine:kindPlural.${k}`);

/** The kind's icon, in the grey of what a cable passes through: neither a
 *  host's colour nor an appliance's. */
export function InLineKindIcon({ kind, size = 16, className }: { kind: InLineKind; size?: number; className?: string }) {
  const Icon = IN_LINE_ICON[kind];
  return <Icon size={size} aria-hidden className={cn("shrink-0", className ?? "text-default-500")} />;
}

export function InLineKindChip({ kind }: { kind: InLineKind }) {
  useTranslation("inLine");
  return (
    <Chip mono uppercase>
      {inLineKind(kind)}
    </Chip>
  );
}

const peerTone = (n: PassNode) => (n.kind !== "peer" ? "text-default-600" : n.peer.kind === "host" ? "text-success-fg" : "text-appliance-fg");

/** One thing met along a connection, linking to its page. */
function Node({ n, selfId }: { n: PassNode; selfId?: string }) {
  if (n.kind === "peer") return <PeerLink peer={n.peer} />;
  if (n.kind === "line") {
    return (
      <span className="inline-flex min-w-0 items-center gap-1.5 text-default-600">
        <Globe size={13} aria-hidden className="shrink-0 text-default-400" />
        <span className="truncate">{n.text}</span>
      </span>
    );
  }
  if (selfId && n.step.device_id === selfId) return <span className="min-w-0 truncate font-semibold">{stepText(n.step)}</span>;
  return <StepLink step={n.step} />;
}

/** One step, linking to its page; hidden, it only says there is one (#742). */
function StepLink({ step, className }: { step: PathStep; className?: string }) {
  if (!step.device_id || !step.kind) return <HiddenEnd className={className} />;
  return (
    <Link to={`/in-line-devices/${step.device_id}`} className={cn("inline-flex min-w-0 items-center gap-1.5 font-mono text-default-600 hover:underline", className)}>
      <InLineKindIcon kind={step.kind} size={13} />
      <span className="truncate">{stepText(step)}</span>
    </Link>
  );
}

/** What a cable or a line passes through, one step under the other. */
export function PathSteps({ path, className }: { path: PathStep[]; className?: string }) {
  return (
    <ol className={cn("flex flex-col gap-1 text-[12.5px]", className)}>
      {path.map((s, i) => (
        <li key={s.device_id ?? i} className="flex min-w-0">
          <StepLink step={s} />
        </li>
      ))}
    </ol>
  );
}

/** The same in a row, beside the device at the end. */
export function PathInline({ path, className }: { path: PathStep[]; className?: string }) {
  if (!path.length) return null;
  return (
    <span className={cn("inline-flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11.5px]", className)}>
      {path.map((s, i) => (
        <StepLink key={s.device_id ?? i} step={s} />
      ))}
    </span>
  );
}

/** A connection on one line, without the device it is shown on. */
export function PassRow({ pass, selfId }: { pass: InLinePass; selfId: string }) {
  const nodes = passNodes(pass).filter((n) => n.kind !== "step" || n.step.device_id !== selfId);
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[13px]">
      {nodes.map((n, i) => (
        <Fragment key={i}>
          {i > 0 && <ArrowRight size={12} aria-hidden className="shrink-0 text-default-400" />}
          <Node n={n} selfId={selfId} />
        </Fragment>
      ))}
    </span>
  );
}

/** The same as plain text, its two ends alone: for a card, which is a link. */
export function PassEnds({ pass }: { pass: InLinePass }) {
  const nodes = passNodes(pass).filter((n) => n.kind !== "step");
  return (
    <span className="flex min-w-0 items-center gap-2" title={passNodes(pass).map(nodeText).join(" → ")}>
      {nodes.map((n, i) => (
        <Fragment key={i}>
          {i > 0 && <ArrowRight size={12} aria-hidden className="shrink-0 text-default-400" />}
          <span className={cn("min-w-0 truncate", peerTone(n))}>{nodeText(n)}</span>
        </Fragment>
      ))}
    </span>
  );
}

const DOT = { host: "bg-success", appliance: "bg-appliance" } as const;

/** A connection from top to bottom, this device in bold. */
export function PassChain({ pass, selfId }: { pass: InLinePass; selfId: string }) {
  const nodes = passNodes(pass);
  return (
    <ol className="flex flex-col font-mono text-[13px]">
      {nodes.map((n, i) => (
        <li key={i} className="relative flex min-w-0 items-center gap-2.5 py-1">
          {i < nodes.length - 1 && <span aria-hidden className="absolute left-[4px] top-1/2 h-full w-px bg-foreground/15" />}
          <span
            aria-hidden
            className={cn(
              "relative size-[9px] shrink-0 rounded-full",
              n.kind === "peer" ? DOT[n.peer.kind] : "border-2 border-default-500 bg-content1"
            )}
          />
          <Node n={n} selfId={selfId} />
        </li>
      ))}
    </ol>
  );
}
