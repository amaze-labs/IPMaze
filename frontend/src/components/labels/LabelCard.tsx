import { Card, Chip, Pressable } from "@heroui/react";
import { Server, Tag } from "lucide-react";

import { Label } from "@/api/schemas";
import { labelColor } from "@/lib/labelColor";

interface LabelCardProps {
  label: Label;
  hostCount: number;
  onEdit: (label: Label) => void;
  index?: number;
}

export function LabelCard({
  label,
  hostCount,
  onEdit,
  index = 0,
}: LabelCardProps) {
  // Deterministic colour per label — same hue you'd see anywhere this
  // label is rendered as a chip (HostsTable, HostDetailsPage).
  // Decouples the tile from the user-picked accent.
  const c = labelColor(label.id);
  return (
    <div
      className="animate-slide-up"
      style={{
        animationDelay: `${Math.min(index * 50, 400)}ms`,
        animationFillMode: "backwards",
      }}
    >
      <Pressable onPress={() => onEdit(label)}>
        <Card
          role="button"
          tabIndex={0}
          className="p-0 gap-0 cursor-pointer text-left outline-none focus-visible:ring-2 focus-visible:ring-primary/60 touch-pan-y group !rounded-2xl bg-content1/60 border border-foreground/[0.06] hover:border-primary/40 transition-[border-color,box-shadow] duration-300 ease-out overflow-hidden shadow-none hover:shadow-glow-sm w-full ring-inner-soft"
        >
          <Card.Content className="gap-0 p-3.5">
            <div className="flex items-center gap-3">
              <div className="relative shrink-0">
                <div
                  className="absolute inset-0 rounded-xl blur-md opacity-40"
                  style={{ backgroundColor: c.color }}
                />
                <div
                  className="relative w-10 h-10 rounded-xl flex items-center justify-center text-white shadow-md ring-inner-soft"
                  style={{ backgroundColor: c.bg }}
                >
                  <Tag size={16} strokeWidth={1.75} />
                </div>
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-semibold tracking-tight line-clamp-1 leading-tight">
                  {label.name}
                </h3>
                {label.description ? (
                  <p className="text-xs text-default-500 line-clamp-1 mt-0.5 leading-tight">
                    {label.description}
                  </p>
                ) : (
                  <p className="text-xs text-default-400/60 italic mt-0.5 leading-tight">
                    No description
                  </p>
                )}
              </div>
              <Chip
                size="sm"
                variant="soft"
                className="rounded-full h-6 bg-foreground/[0.04] border border-foreground/[0.08] shrink-0"
              >
                <Server size={10} className="ml-1 text-primary-400" />
                <Chip.Label className="text-[10px] font-mono uppercase tracking-wider px-1.5 text-default-500">
                  {hostCount} {hostCount === 1 ? "host" : "hosts"}
                </Chip.Label>
              </Chip>
            </div>
          </Card.Content>
        </Card>
      </Pressable>
    </div>
  );
}
