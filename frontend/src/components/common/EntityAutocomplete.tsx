import { ReactNode } from "react";
import {
  CloseButton,
  ComboBox,
  FieldError,
  Input,
  ListBox,
} from "@heroui/react";
import { Plus } from "lucide-react";

import { SelectItem } from "@/components/ui/fields";

/**
 * Searchable single-select picker over a list of entities.
 *
 * Thin wrapper around HeroUI's `ComboBox` (an inline text input that
 * filters the list as you type — HeroUI 2's `Autocomplete` behaviour).
 * Each option keeps separate title + description slots (the shared
 * `SelectItem`: a `ListBox.Item` with `Label` + `Description`) rather
 * than packing both lines into one node, so very short sub-text (e.g. a
 * host with only "physical" under the hostname) never visually merges
 * into the next row's title.
 *
 * The component is generic over T: pass any entity type and supply
 * key/search/title/description functions. The selected value is
 * exchanged as a plain string id (or null when cleared).
 */

// `T extends object` is required by React Aria's `ComboBox.defaultItems`
// generic constraint (`Iterable<object>`). Every entity in this app is
// a record/object so the constraint is satisfied in practice.
interface EntityAutocompleteProps<T extends object> {
  items: T[];

  /** Selected id, or null/undefined when nothing is selected. */
  value: string | null | undefined;

  /** Called with the new id, or null when the user clears the field. */
  onChange: (id: string | null) => void;

  /** Stable key per item (typically the UUID). */
  getKey: (item: T) => string;

  /**
   * Plain-text representation of the entity used for filtering AND for
   * what the trigger shows once an option is picked. Should include any
   * sub-context that the user might search for (e.g. site name for a
   * network: `"192.168.1.0/24 Milano HQ"`).
   */
  searchText: (item: T) => string;

  /** Main label, fills the option's title slot. */
  getTitle: (item: T) => ReactNode;

  /** Optional sub-label, fills the option's description slot. */
  getDescription?: (item: T) => ReactNode | string | null | undefined;

  placeholder?: string;
  /** Text shown when `items` is empty. */
  emptyPlaceholder?: string;
  isInvalid?: boolean;
  errorMessage?: string;
  isDisabled?: boolean;
  /**
   * Marks the underlying ComboBox as required — surfaces both
   * the visible asterisk and `aria-required="true"` on the form control.
   * Matches the prop the form modals already pass to plain `<Input>` /
   * `<Select>` siblings (commit 46ec6b0).
   */
  isRequired?: boolean;
  /** Whether the user can clear the selection. Default: true. */
  isClearable?: boolean;
  id?: string;
  ariaLabel?: string;
  /** Optional `(a, b) => number` to control option order. */
  sortBy?: (a: T, b: T) => number;

  /**
   * When provided, renders a small "+ {createLabel}" action below the field
   * that opens an inline create flow. The parent is responsible for opening
   * the relevant create modal and, on success, selecting the new entity.
   * Pass `undefined` for read-only users so the affordance never appears.
   * Note: shown even when `items` is empty (the empty state is the prime
   * use case for inline creation), but hidden when `isDisabled` is set.
   */
  onCreateNew?: () => void;
  /** Label for the inline create action, e.g. "Create new site". */
  createLabel?: string;
}

// Per-item styling. React Aria's ListBox renders items in normal block
// flow (no virtualizer unless one is asked for), so margin / padding /
// min-height behave as expected. `pe-8` keeps the text clear of the
// selected-item checkmark, which HeroUI 3 positions absolutely.
const itemBaseClass = [
  "!rounded-lg",
  "!my-1.5",
  "!py-3 !ps-3 !pe-8",
  "!min-h-[52px]",
  "!bg-content2",
  "!border !border-foreground/[0.08]",
  "data-[hovered=true]:!bg-foreground/[0.06]",
  "data-[hovered=true]:!border-foreground/[0.15]",
  "data-[focused=true]:!bg-foreground/[0.06]",
  "transition-colors",
].join(" ");

export function EntityAutocomplete<T extends object>({
  items,
  value,
  onChange,
  getKey,
  searchText,
  getTitle,
  getDescription,
  placeholder,
  emptyPlaceholder,
  isInvalid,
  errorMessage,
  isDisabled,
  isRequired,
  isClearable = true,
  id,
  ariaLabel,
  sortBy,
  onCreateNew,
  createLabel,
}: EntityAutocompleteProps<T>) {
  const sorted = sortBy ? [...items].sort(sortBy) : items;
  const disabledFromEmpty = items.length === 0;
  // Surface inline-create even when the list is empty (no items yet is the
  // prime reason to create one); only hide it when explicitly disabled.
  const showCreate = !!onCreateNew && !isDisabled;

  const disabled = isDisabled ?? disabledFromEmpty;
  const showClear = isClearable && !!value && !disabled;

  const picker = (
    <ComboBox
      id={id}
      aria-label={ariaLabel}
      defaultItems={sorted}
      selectedKey={value ? value : null}
      onSelectionChange={(key) => {
        onChange(key == null ? null : String(key));
      }}
      isDisabled={disabled}
      isRequired={isRequired}
      isInvalid={isInvalid}
      // Keep the popover open on a query with no match, so "No matches"
      // shows instead of the list silently closing.
      allowsEmptyCollection
      fullWidth
    >
      <ComboBox.InputGroup>
        <Input
          placeholder={
            disabledFromEmpty && emptyPlaceholder ? emptyPlaceholder : placeholder
          }
          className={`text-sm placeholder:text-default-500 ${showClear ? "!pe-14" : ""}`}
        />
        {showClear && (
          <CloseButton
            aria-label="Clear"
            onPress={() => onChange(null)}
            className="absolute end-7 top-1/2 -translate-y-1/2 bg-transparent text-default-400"
          />
        )}
        {/* The trigger must stay the group's last child: HeroUI injects
            the group props into it. */}
        <ComboBox.Trigger />
      </ComboBox.InputGroup>
      <FieldError>{errorMessage}</FieldError>
      <ComboBox.Popover className="border border-foreground/[0.08] bg-content1/95 backdrop-blur-xl">
        <ListBox
          className="p-2 max-h-64 overflow-y-auto"
          renderEmptyState={() => (
            <div className="px-3 py-2 text-sm text-default-500">No matches</div>
          )}
        >
          {(item: T) => {
            const description = getDescription ? getDescription(item) : undefined;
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
  );

  if (!showCreate) return picker;

  return (
    <div>
      {picker}
      <button
        type="button"
        onClick={onCreateNew}
        className="mt-1.5 inline-flex items-center gap-1 pl-1 text-xs font-medium text-primary-400 hover:text-primary-300 transition-colors"
      >
        <Plus size={13} strokeWidth={2.5} />
        {createLabel ?? "Create new"}
      </button>
    </div>
  );
}
