import { Card, CardBody, Chip } from "@heroui/react";
import { Cpu, HardDrive, Server, Tag as TagIcon } from "lucide-react";

import { Host, HostKind, Label } from "@/api/schemas";
import { labelColor } from "@/lib/labelColor";

const KIND_PRESENTATION: Record<
  HostKind,
  { label: string; icon: typeof Cpu; base: string; content: string }
> = {
  physical: {
    label: "Physical",
    icon: HardDrive,
    base: "h-6 bg-foreground/[0.06] border border-foreground/[0.10] shrink-0",
    content:
      "text-[10px] font-mono uppercase tracking-wider px-1.5 text-default-400 font-medium",
  },
  virtual: {
    label: "Virtual",
    icon: Cpu,
    base: "h-6 bg-secondary/15 border border-secondary/30 shrink-0",
    content:
      "text-[10px] font-mono uppercase tracking-wider px-1.5 text-secondary font-medium",
  },
};

interface HostCardProps {
  host: Host;
  label?: Label;
  onEdit: (host: Host) => void;
  index?: number;
}

export function HostCard({ host, label, onEdit, index = 0 }: HostCardProps) {
  const kind: HostKind = host.kind ?? "physical";
  const kp = KIND_PRESENTATION[kind];
  const KindIcon = kp.icon;

  return (
    <div
      className="animate-slide-up"
      style={{
        animationDelay: `${Math.min(index * 50, 400)}ms`,
        animationFillMode: "backwards",
      }}
    >
      <Card
        isPressable
        disableRipple
        onPress={() => onEdit(host)}
        className="group !rounded-[28px] bg-content1/60 border border-foreground/[0.06] hover:border-primary/40 transition-[border-color,box-shadow] duration-300 ease-out overflow-hidden shadow-none hover:shadow-glow-sm w-full ring-inner-soft"
      >
        <CardBody className="p-5 space-y-4">
          {/* Header: icon + hostname + virtual chip */}
          <div className="flex items-start gap-3">
            <div className="relative shrink-0">
              <div className="absolute inset-0 rounded-xl bg-gradient-primary blur-md opacity-40" />
              <div className="relative w-10 h-10 rounded-xl bg-gradient-primary-vivid flex items-center justify-center text-white shadow-md shadow-primary/30 ring-inner-soft">
                <Server size={16} strokeWidth={1.75} />
              </div>
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="text-base font-semibold tracking-tight font-mono line-clamp-1 leading-tight">
                {host.hostname}
              </h3>
              {host.description ? (
                <p className="text-xs text-default-500 line-clamp-1 mt-0.5 leading-tight">
                  {host.description}
                </p>
              ) : (
                <p className="text-xs text-default-400/60 italic mt-0.5 leading-tight">
                  No description
                </p>
              )}
            </div>
            <Chip
              size="sm"
              variant="flat"
              startContent={<KindIcon size={10} className="ml-1" />}
              classNames={{ base: kp.base, content: kp.content }}
            >
              {kp.label}
            </Chip>
          </div>

          {/* Label chip (if any) — deterministic per-label colour so it
              stays stable across accent changes and matches whatever the
              same label looks like in HostsTable / HostDetailsPage. */}
          {label && (() => {
            const c = labelColor(label.id);
            return (
              <div className="flex flex-wrap gap-1.5">
                <span
                  className="inline-flex items-center gap-1 h-6 px-2 rounded-full border text-[10px] uppercase tracking-wider font-medium whitespace-nowrap"
                  style={{ borderColor: c.borderColor, color: c.color }}
                >
                  <TagIcon size={10} />
                  {label.name}
                </span>
              </div>
            );
          })()}

          {/* Footer: stat chip placeholder */}
          <div className="flex items-center gap-2 pt-3 border-t border-foreground/[0.05]">
            <Chip
              size="sm"
              variant="flat"
              isDisabled
              classNames={{
                base: "h-6 bg-foreground/[0.04]",
                content:
                  "text-[10px] font-mono uppercase tracking-wider px-1.5 text-default-500",
              }}
            >
              — interfaces
            </Chip>
          </div>
        </CardBody>
      </Card>
    </div>
  );
}
