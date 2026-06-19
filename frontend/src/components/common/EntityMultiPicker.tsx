import { ReactNode, useMemo, useState } from "react";
import { Autocomplete, AutocompleteItem, Chip } from "@heroui/react";
import { Plus } from "lucide-react";

/**
 * Searchable multi-select picker.
 *
 * HeroUI v2 does not ship a searchable multi-select, so we compose one
 * out of two primitives:
 *
 *   1. A row of removable `Chip`s showing the currently selected items.
 *   2. A single-select `Autocomplete` listing the items that are NOT
 *      currently selected. Picking one appends it; the input clears
 *      itself ready for the next addition.
 *
 * Options are rendered via HeroUI's NATIVE title + description slots
 * (children + `description` prop). Earlier attempts to pack both lines
 * into `children` looked great for items with long sub-text but broke
 * for items with very short sub-text (e.g. a host with only "physical"
 * under the hostname): sub-labels visually merged into the next row.
 * Going through HeroUI's intended slots makes the dropdown read clean
 * regardless of content length.
 */

// `T extends object` is required by HeroUI's `Autocomplete.defaultItems`
// generic constraint (`Iterable<object>`).
interface EntityMultiPickerProps<T extends object> {
  items: T[];

  /** Currently selected ids. */
  selectedIds: string[];

  /** Called with the next ids list. */
  onChange: (ids: string[]) => void;

  /** Stable key per item (typically the UUID). */
  getKey: (item: T) => string;

  /**
   * Plain-text representation used for filtering. Should include any
   * sub-context the user might type (e.g. site name for a host).
   */
  searchText: (item: T) => string;

  /** Main label, fills the AutocompleteItem `title` slot. */
  getTitle: (item: T) => ReactNode;

  /** Optional sub-label, fills the AutocompleteItem `description` slot. */
  getDescription?: (item: T) => ReactNode | string | null | undefined;

  /** Compact representation rendered inside a Chip. */
  renderChip: (item: T) => ReactNode;

  placeholder?: string;
  /** Shown when `items` is empty. */
  emptyPlaceholder?: string;
  isDisabled?: boolean;
  id?: string;
  ariaLabel?: string;
  /** Optional `(a, b) => number` to control option order. */
  sortBy?: (a: T, b: T) => number;

  /**
   * When provided, renders a small "+ {createLabel}" action below the field
   * that opens an inline create flow. The parent opens the relevant create
   * modal and, on success, appends the new entity to the selection. Pass
   * `undefined` for read-only users. Hidden when `isDisabled` is set.
   */
  onCreateNew?: () => void;
  /** Label for the inline create action, e.g. "Create new label". */
  createLabel?: string;
}

const inputWrapperBase =
  "bg-foreground/[0.03] border-foreground/[0.08] data-[hover=true]:border-foreground/[0.15] group-data-[focus=true]:border-primary/70 group-data-[focus=true]:bg-foreground/[0.05] data-[focus-visible=true]:!ring-0 data-[focus-visible=true]:!ring-offset-0 shadow-none";

const popoverContentBase =
  "bg-content1/95 border border-foreground/[0.08] backdrop-blur-xl !p-2";

// Per-item styling. With virtualization OFF (via isVirtualized={false}
// on the Autocomplete below), items use normal block flow and our
// margin / padding / min-height all behave normally.
const itemBaseClass = [
  "!rounded-lg",
  "!my-1.5",
  "!p-3",
  "!min-h-[52px]",
  "!bg-content2",
  "!border !border-foreground/[0.08]",
  "data-[hover=true]:!bg-foreground/[0.06]",
  "data-[hover=true]:!border-foreground/[0.15]",
  "data-[focus=true]:!bg-foreground/[0.06]",
  "data-[selectable=true]:focus:!bg-foreground/[0.08]",
  "transition-colors",
].join(" ");

export function EntityMultiPicker<T extends object>({
  items,
  selectedIds,
  onChange,
  getKey,
  searchText,
  getTitle,
  getDescription,
  renderChip,
  placeholder,
  emptyPlaceholder,
  isDisabled,
  id,
  ariaLabel,
  sortBy,
  onCreateNew,
  createLabel,
}: EntityMultiPickerProps<T>) {
  const [inputValue, setInputValue] = useState("");
  // Surface inline-create even with an empty list; hide only when disabled.
  const showCreate = !!onCreateNew && !isDisabled;

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const selectedItems = useMemo(() => {
    // Preserve the order the user picked them in, not the items list
    // order — keeps chips stable as the user types.
    const byKey = new Map<string, T>();
    for (const it of items) byKey.set(getKey(it), it);
    const out: T[] = [];
    for (const id of selectedIds) {
      const it = byKey.get(id);
      if (it) out.push(it);
    }
    return out;
  }, [items, selectedIds, getKey]);

  const availableItems = useMemo(() => {
    const filtered = items.filter((it) => !selectedSet.has(getKey(it)));
    return sortBy ? filtered.sort(sortBy) : filtered;
  }, [items, selectedSet, getKey, sortBy]);

  const disabledFromEmpty = items.length === 0;
  const allPicked =
    !disabledFromEmpty && availableItems.length === 0;

  const add = (key: string) => {
    if (selectedSet.has(key)) return;
    onChange([...selectedIds, key]);
  };
  const remove = (key: string) =>
    onChange(selectedIds.filter((k) => k !== key));

  return (
    <div className="space-y-2">
      {selectedItems.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {selectedItems.map((item) => {
            const key = getKey(item);
            return (
              <Chip
                key={key}
                size="sm"
                variant="flat"
                onClose={() => remove(key)}
                classNames={{
                  base: "h-7 bg-primary/15 border border-primary/30",
                  content:
                    "text-[11px] font-medium tracking-wide text-primary-300 pl-1",
                  closeButton:
                    "text-primary-300 hover:text-primary-200 opacity-70 hover:opacity-100",
                }}
              >
                {renderChip(item)}
              </Chip>
            );
          })}
        </div>
      )}

      <Autocomplete
        id={id}
        aria-label={ariaLabel}
        defaultItems={availableItems}
        // CRITICAL: disable React Aria's virtualizer so items render
        // in normal block flow instead of being absolutely positioned
        // with fixed translateY offsets. Without this, no amount of
        // margin / min-h on items can create gap, because absolute
        // positioning ignores margin's effect on siblings. With
        // virtualization off, all our per-item styling works as you'd
        // expect from CSS first principles.
        isVirtualized={false}
        // Force re-mount when selection changes so the internal filter
        // resets and doesn't show "no matches" after a pick.
        key={selectedIds.length}
        inputValue={inputValue}
        onInputChange={setInputValue}
        placeholder={
          disabledFromEmpty
            ? emptyPlaceholder ?? "No items available"
            : allPicked
              ? "All items selected"
              : placeholder
        }
        selectedKey={null}
        onSelectionChange={(key) => {
          if (key != null) {
            add(String(key));
            setInputValue("");
          }
        }}
        variant="bordered"
        radius="md"
        isDisabled={isDisabled ?? (disabledFromEmpty || allPicked)}
        isClearable={false}
        inputProps={{
          classNames: {
            inputWrapper: inputWrapperBase,
            input: "text-sm placeholder:text-default-500",
          },
        }}
        popoverProps={{
          classNames: { content: popoverContentBase },
        }}
        listboxProps={{
          emptyContent: "No matches",
        }}
      >
        {(item) => {
          const description = getDescription
            ? getDescription(item)
            : undefined;
          return (
            <AutocompleteItem
              key={getKey(item)}
              textValue={searchText(item)}
              description={description ?? undefined}
              classNames={{ base: itemBaseClass }}
            >
              {getTitle(item)}
            </AutocompleteItem>
          );
        }}
      </Autocomplete>

      {showCreate && (
        <button
          type="button"
          onClick={onCreateNew}
          className="inline-flex items-center gap-1 pl-1 text-xs font-medium text-primary-400 hover:text-primary-300 transition-colors"
        >
          <Plus size={13} strokeWidth={2.5} />
          {createLabel ?? "Create new"}
        </button>
      )}
    </div>
  );
}
