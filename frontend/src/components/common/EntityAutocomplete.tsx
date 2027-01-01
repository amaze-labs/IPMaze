import { ReactNode } from "react";
import { Plus } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ComboBoxInput, nothingToOffer, type RemoteItems } from "@/components/ui/fields";

/**
 * Searchable single-select picker over a list of entities.
 *
 * Thin wrapper around `ComboBoxInput` (an inline text input that filters
 * the list as you type — HeroUI 2's `Autocomplete` behaviour).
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

  /** `items` are asked for while one types (`useChoices`), in the order to
   *  show them: `sortBy` is not for these. */
  remote?: RemoteItems;

  /** Selected id, or null/undefined when nothing is selected. */
  value: string | null | undefined;

  /** Called with the new id, or null when the user clears the field. */
  onChange: (id: string | null) => void;

  /** Stable key per item (typically the UUID). */
  getKey: (item: T) => string;

  /**
   * Plain-text words the user might type to find the entity, sub-context
   * included (the site of a network: `"192.168.1.0/24 Bravo HQ"`). Also
   * what the input shows once an option is picked, unless `getLabel` says
   * otherwise.
   */
  searchText: (item: T) => string;

  /** What the input shows once an option is picked, when that is not the
   *  whole `searchText`: `10.10.0.0/24 · VLAN 10`, not the run-on
   *  "10.10.0.0/24 Servers VLAN 10 Bravo HQ". */
  getLabel?: (item: T) => string;

  /** Main label, fills the option's title slot. */
  getTitle: (item: T) => ReactNode;

  /** Optional sub-label, fills the option's description slot. */
  getDescription?: (item: T) => ReactNode | string | null | undefined;

  /** Optional badge at the option's right end. */
  getEndContent?: (item: T) => ReactNode;

  /** Optional heading an option goes under (null: under none); with `sortBy`
   *  in group order. */
  getGroup?: (item: T) => string | null;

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
  /** For an address or identifier label: `font-mono`. */
  inputClassName?: string;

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

export function EntityAutocomplete<T extends object>({
  items,
  remote,
  value,
  onChange,
  getKey,
  searchText,
  getLabel,
  getTitle,
  getDescription,
  getEndContent,
  getGroup,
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
  inputClassName,
  onCreateNew,
  createLabel,
}: EntityAutocompleteProps<T>) {
  const { t } = useTranslation(["layout", "common"]);
  const sorted = sortBy ? [...items].sort(sortBy) : items;
  const disabledFromEmpty = items.length === 0 && nothingToOffer(remote);
  // A value whose row hasn't come: never its id, and never dropped.
  const unnamed = !!remote && !!value && !items.some((it) => getKey(it) === value);
  const nameless = unnamed ? (remote.problem ?? t(remote.searching ? "common:states.loading" : "common:cantSee")) : undefined;
  // Surface inline-create even when the list is empty (no items yet is the
  // prime reason to create one); only hide it when explicitly disabled.
  const showCreate = !!onCreateNew && !isDisabled;

  const disabled = isDisabled ?? (disabledFromEmpty && !unnamed);

  const picker = (
    <ComboBoxInput<T>
      id={id}
      aria-label={ariaLabel}
      items={sorted}
      remote={remote}
      getKey={getKey}
      getLabel={getLabel ?? searchText}
      searchText={getLabel ? searchText : undefined}
      getTitle={getTitle}
      getDescription={getDescription}
      getEndContent={getEndContent}
      getGroup={getGroup}
      selectedKey={value ? value : null}
      onSelectionChange={onChange}
      onClear={isClearable ? () => onChange(null) : undefined}
      placeholder={nameless ?? (disabledFromEmpty && emptyPlaceholder ? emptyPlaceholder : placeholder)}
      isDisabled={disabled}
      isRequired={isRequired}
      isInvalid={isInvalid}
      errorMessage={errorMessage}
      inputClassName={inputClassName}
    />
  );

  if (!showCreate) return picker;

  return (
    <div>
      {picker}
      <button
        type="button"
        onClick={onCreateNew}
        className="mt-1.5 inline-flex items-center gap-1 pl-1 text-xs font-medium text-link hover:underline transition-colors"
      >
        <Plus size={13} strokeWidth={2.5} />
        {createLabel ?? t("picker.createNew")}
      </button>
    </div>
  );
}
