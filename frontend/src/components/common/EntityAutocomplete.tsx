import { ReactNode } from "react";
import { Autocomplete, AutocompleteItem } from "@heroui/react";
import { Plus } from "lucide-react";

/**
 * Searchable single-select picker over a list of entities.
 *
 * Thin wrapper around HeroUI's `Autocomplete`. We deliberately use
 * HeroUI's NATIVE `description` prop on each `AutocompleteItem` rather
 * than packing both lines of content into `children` — that route gave
 * a perfectly fine layout for long sub-text but broke down for very
 * short sub-text (e.g. a host with only "physical" under the hostname),
 * with sub-labels visually merging into the next row's title. Going
 * through the title+description slots makes HeroUI do the right thing.
 *
 * The component is generic over T: pass any entity type and supply
 * key/search/title/description functions. The selected value is
 * exchanged as a plain string id (or null when cleared).
 */

// `T extends object` is required by HeroUI's `Autocomplete.defaultItems`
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

  /** Main label, fills the AutocompleteItem `title` slot. */
  getTitle: (item: T) => ReactNode;

  /** Optional sub-label, fills the AutocompleteItem `description` slot. */
  getDescription?: (item: T) => ReactNode | string | null | undefined;

  placeholder?: string;
  /** Text shown when `items` is empty. */
  emptyPlaceholder?: string;
  isInvalid?: boolean;
  errorMessage?: string;
  isDisabled?: boolean;
  /**
   * Marks the underlying HeroUI Autocomplete as required — surfaces both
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

const inputWrapperBase =
  "bg-foreground/[0.03] border-foreground/[0.08] data-[hover=true]:border-foreground/[0.15] group-data-[focus=true]:border-primary/70 group-data-[focus=true]:bg-foreground/[0.05] data-[focus-visible=true]:!ring-0 data-[focus-visible=true]:!ring-offset-0 shadow-none";

const popoverContentBase =
  "bg-content1/95 border border-foreground/[0.08] backdrop-blur-xl !p-2";

// Per-item styling. With virtualization OFF (via isVirtualized={false}
// on the Autocomplete below), items use normal block flow and our
// margin / padding / min-height behave as expected.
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

  const picker = (
    <Autocomplete
      id={id}
      aria-label={ariaLabel}
      defaultItems={sorted}
      // CRITICAL: disable React Aria's virtualizer so items render in
      // normal block flow. Without this, items are absolutely
      // positioned with translateY offsets at a fixed step, and no
      // margin/min-height we apply can ever create a gap between
      // them (because abs-positioned siblings don't respect each
      // other's margins). See EntityMultiPicker for the full diagnosis.
      isVirtualized={false}
      placeholder={
        disabledFromEmpty && emptyPlaceholder ? emptyPlaceholder : placeholder
      }
      selectedKey={value ? value : null}
      onSelectionChange={(key) => {
        onChange(key == null ? null : String(key));
      }}
      variant="bordered"
      radius="md"
      isDisabled={isDisabled ?? disabledFromEmpty}
      isRequired={isRequired}
      isInvalid={isInvalid}
      errorMessage={errorMessage}
      isClearable={isClearable}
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
        const description = getDescription ? getDescription(item) : undefined;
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
