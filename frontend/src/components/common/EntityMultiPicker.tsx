import { ReactNode, useMemo, useState } from "react";
import { Chip, CloseButton, ComboBox, Input, ListBox } from "@heroui/react";
import { Plus } from "lucide-react";

import { SelectItem } from "@/components/ui/fields";

/**
 * Searchable multi-select picker.
 *
 * Composed out of two primitives, which reads better than a chip-in-input
 * multi-select for these entity lists:
 *
 *   1. A row of removable `Chip`s showing the currently selected items.
 *   2. A single-select `ComboBox` listing the items that are NOT
 *      currently selected. Picking one appends it; the input clears
 *      itself ready for the next addition.
 *
 * Options keep separate title + description slots (the shared
 * `SelectItem`: a `ListBox.Item` with `Label` + `Description`). Packing
 * both lines into one node broke for very short sub-text (e.g. a host
 * with only "physical" under the hostname): sub-labels visually merged
 * into the next row.
 */

// `T extends object` is required by React Aria's `ComboBox.defaultItems`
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

  /** Main label, fills the option's title slot. */
  getTitle: (item: T) => ReactNode;

  /** Optional sub-label, fills the option's description slot. */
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

// Per-item styling. React Aria's ListBox renders items in normal block
// flow (no virtualizer unless one is asked for), so margin / padding /
// min-height all behave normally.
const itemBaseClass = [
  "!rounded-lg",
  "!my-1.5",
  "!p-3",
  "!min-h-[52px]",
  "!bg-content2",
  "!border !border-foreground/[0.08]",
  "data-[hovered=true]:!bg-foreground/[0.06]",
  "data-[hovered=true]:!border-foreground/[0.15]",
  "data-[focused=true]:!bg-foreground/[0.06]",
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
                variant="soft"
                className="h-7 gap-0 rounded-full bg-primary/15 border border-primary/30"
              >
                <Chip.Label className="text-[11px] font-medium tracking-wide text-primary-300 pl-1">
                  {renderChip(item)}
                </Chip.Label>
                <CloseButton
                  aria-label="Remove"
                  onPress={() => remove(key)}
                  className="size-4 bg-transparent text-primary-300 hover:text-primary-200 opacity-70 hover:opacity-100"
                />
              </Chip>
            );
          })}
        </div>
      )}

      <ComboBox
        id={id}
        aria-label={ariaLabel}
        defaultItems={availableItems}
        // Force re-mount when selection changes so the internal filter
        // resets and doesn't show "no matches" after a pick.
        key={selectedIds.length}
        inputValue={inputValue}
        onInputChange={setInputValue}
        selectedKey={null}
        onSelectionChange={(key) => {
          if (key != null) {
            add(String(key));
            setInputValue("");
          }
        }}
        isDisabled={isDisabled ?? (disabledFromEmpty || allPicked)}
        // Keep the popover open on a query with no match, so "No matches"
        // shows instead of the list silently closing.
        allowsEmptyCollection
        fullWidth
      >
        <ComboBox.InputGroup>
          <Input
            placeholder={
              disabledFromEmpty
                ? emptyPlaceholder ?? "No items available"
                : allPicked
                  ? "All items selected"
                  : placeholder
            }
            className="text-sm placeholder:text-default-500"
          />
          <ComboBox.Trigger />
        </ComboBox.InputGroup>
        <ComboBox.Popover className="border border-foreground/[0.08] bg-content1/95 backdrop-blur-xl">
          <ListBox
            className="p-2 max-h-64 overflow-y-auto"
            renderEmptyState={() => (
              <div className="px-3 py-2 text-sm text-default-500">No matches</div>
            )}
          >
            {(item: T) => {
              const description = getDescription
                ? getDescription(item)
                : undefined;
              return (
                <SelectItem
                  id={getKey(item)}
                  textValue={searchText(item)}
                  description={description ?? undefined}
                  className={itemBaseClass}
                >
                  {getTitle(item)}
                </SelectItem>
              );
            }}
          </ListBox>
        </ComboBox.Popover>
      </ComboBox>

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
