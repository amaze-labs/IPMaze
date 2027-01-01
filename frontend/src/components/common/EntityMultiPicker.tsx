import { ReactNode, useMemo, useState } from "react";
import { CloseButton } from "@heroui/react";
import { Plus } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Chip, type ChipColor, type ChipTone } from "@/components/common/Chip";
import { ComboBoxInput, nothingToOffer, type RemoteItems } from "@/components/ui/fields";

/**
 * Searchable multi-select picker.
 *
 * Composed out of two primitives, which reads better than a chip-in-input
 * multi-select for these entity lists:
 *
 *   1. A row of removable `Chip`s showing the currently selected items,
 *      each in its entity's own colour (`chipTone`) — never the accent,
 *      which would read as "selected" and make every kind look alike.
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

  /** `items` are asked for while one types (`useChoices`), in the order to
   *  show them: `sortBy` is not for these. */
  remote?: RemoteItems;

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

  /** The chip's colour: a VIP `"vip"`, a cluster `clusterColor(id)`, a
   *  label `labelColor(id)`. Neutral otherwise. */
  chipTone?: (item: T) => ChipTone | ChipColor;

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

export function EntityMultiPicker<T extends object>({
  items,
  remote,
  selectedIds,
  onChange,
  getKey,
  searchText,
  getTitle,
  getDescription,
  renderChip,
  chipTone,
  placeholder,
  emptyPlaceholder,
  isDisabled,
  id,
  ariaLabel,
  sortBy,
  onCreateNew,
  createLabel,
}: EntityMultiPickerProps<T>) {
  const { t } = useTranslation(["layout", "common"]);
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

  const disabledFromEmpty = items.length === 0 && nothingToOffer(remote);
  const allPicked =
    !disabledFromEmpty && availableItems.length === 0 && nothingToOffer(remote);
  // Picked, and their rows still on the way.
  const unnamed = remote && (remote.searching || remote.problem) ? selectedIds.length - selectedItems.length : 0;

  const add = (key: string) => {
    if (selectedSet.has(key)) return;
    onChange([...selectedIds, key]);
  };
  const remove = (key: string) =>
    onChange(selectedIds.filter((k) => k !== key));

  return (
    <div className="space-y-2">
      {selectedItems.length + unnamed > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {selectedItems.map((item) => {
            const key = getKey(item);
            return (
              <Chip key={key} mono tone={chipTone?.(item) ?? "neutral"} className="h-6 min-w-0 max-w-full shrink gap-0.5 pe-0.5">
                <span className="min-w-0 truncate">{renderChip(item)}</span>
                <CloseButton
                  aria-label={t("common:actions.remove")}
                  isDisabled={isDisabled}
                  onPress={() => remove(key)}
                  className="size-4 shrink-0 bg-transparent text-current opacity-60 hover:opacity-100"
                />
              </Chip>
            );
          })}
          {Array.from({ length: unnamed }, (_, i) => (
            <Chip key={i} mono tone="neutral" className="h-6">
              …
            </Chip>
          ))}
        </div>
      )}

      <ComboBoxInput<T>
        id={id}
        aria-label={ariaLabel}
        items={availableItems}
        remote={remote}
        // Force re-mount when selection changes so the internal filter
        // resets and doesn't show "no matches" after a pick.
        key={selectedIds.length}
        getKey={getKey}
        getLabel={searchText}
        getTitle={getTitle}
        getDescription={getDescription}
        inputValue={inputValue}
        onInputChange={setInputValue}
        selectedKey={null}
        onSelectionChange={(key) => {
          if (key != null) {
            add(key);
            setInputValue("");
          }
        }}
        isDisabled={isDisabled ?? (disabledFromEmpty || allPicked)}
        placeholder={
          disabledFromEmpty
            ? emptyPlaceholder ?? t("picker.noItems")
            : allPicked
              ? t("picker.allSelected")
              : placeholder
        }
      />

      {showCreate && (
        <button
          type="button"
          onClick={onCreateNew}
          className="inline-flex items-center gap-1 pl-1 text-xs font-medium text-link hover:underline transition-colors"
        >
          <Plus size={13} strokeWidth={2.5} />
          {createLabel ?? t("picker.createNew")}
        </button>
      )}
    </div>
  );
}
