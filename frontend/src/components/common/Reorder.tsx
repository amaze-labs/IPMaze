import { useCallback, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { ChevronDown, ChevronUp, GripVertical } from "lucide-react";

import i18n from "@/i18n";
import { cn } from "@/lib/utils";

/** Move `list[from]` to `to`, everything in between shifting by one. */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/**
 * Drag-to-reorder for a vertical list (#199), with pointer events so mouse,
 * pen and touch all work (HTML5 drag and drop does nothing on a phone). Rows
 * register their element; the handle captures the pointer, and every row
 * midpoint the pointer crosses moves the dragged item there — live, so the
 * list itself is the preview.
 */
export function useDragReorder(ids: string[], onMove: (from: number, to: number) => void) {
  const rows = useRef(new Map<string, HTMLElement>());
  const [dragging, setDragging] = useState<string | null>(null);

  const rowRef = useCallback(
    (id: string) => (el: HTMLElement | null) => {
      if (el) rows.current.set(id, el);
      else rows.current.delete(id);
    },
    []
  );

  const handleProps = (id: string) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      setDragging(id);
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      if (dragging !== id) return;
      const from = ids.indexOf(id);
      let to = from;
      ids.forEach((other, k) => {
        const r = rows.current.get(other)?.getBoundingClientRect();
        if (!r) return;
        const mid = r.top + r.height / 2;
        if (k < from && e.clientY < mid) to = Math.min(to, k);
        if (k > from && e.clientY > mid) to = Math.max(to, k);
      });
      if (to !== from) onMove(from, to);
    },
    onPointerUp: () => setDragging(null),
    onPointerCancel: () => setDragging(null),
  });

  return { rowRef, handleProps, dragging };
}

/** A row's reorder controls: the drag handle between Move up and Move down
 *  (the buttons are the keyboard and screen-reader path). */
export function ReorderControls({
  name,
  index,
  count,
  onMove,
  handle,
  isDisabled,
}: {
  /** What the row is, for the buttons' labels ("Move eth0 up"). */
  name: string;
  index: number;
  count: number;
  onMove: (from: number, to: number) => void;
  handle: ReturnType<ReturnType<typeof useDragReorder>["handleProps"]>;
  isDisabled?: boolean;
}) {
  const arrow = "flex h-4 w-5 items-center justify-center rounded text-default-400 hover:text-foreground disabled:opacity-30 disabled:hover:text-default-400";
  return (
    <div className="-my-1 flex shrink-0 flex-col items-center">
      <button
        type="button"
        className={arrow}
        aria-label={i18n.t("layout:reorder.up", { name })}
        disabled={isDisabled || index === 0}
        onClick={() => onMove(index, index - 1)}
      >
        <ChevronUp size={13} />
      </button>
      <span
        {...(isDisabled ? {} : handle)}
        aria-hidden
        title={i18n.t("layout:reorder.drag")}
        className={cn(
          "flex h-5 w-5 touch-none items-center justify-center text-default-400",
          isDisabled ? "opacity-30" : "cursor-grab active:cursor-grabbing hover:text-foreground"
        )}
      >
        <GripVertical size={14} />
      </span>
      <button
        type="button"
        className={arrow}
        aria-label={i18n.t("layout:reorder.down", { name })}
        disabled={isDisabled || index === count - 1}
        onClick={() => onMove(index, index + 1)}
      >
        <ChevronDown size={13} />
      </button>
    </div>
  );
}
