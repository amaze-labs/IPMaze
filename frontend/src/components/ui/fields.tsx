import type {
  ChangeEventHandler,
  ComponentProps,
  FocusEventHandler,
  KeyboardEventHandler,
  ReactNode,
  Ref,
} from "react";
import { useEffect, useState } from "react";
import {
  CloseButton,
  ComboBox,
  Description,
  FieldError,
  Header,
  Input,
  InputGroup,
  Label,
  ListBox,
  Select,
  Switch,
  TextArea,
  TextField,
  type Key,
} from "@heroui/react";

// twMerge, not `@/lib/utils` cn (plain clsx): a call site's className has to
// win over the wrapper's own defaults when they touch the same property.
import { twMerge as cn } from "tailwind-merge";

import i18n from "@/i18n";

// HeroUI 3 split HeroUI 2's all-in-one fields into compound parts (TextField
// + Label + Input + FieldError, Select + Trigger + Popover + ListBox, …).
// These wrappers compose them the one way the app lays a field out, so a call
// site says what the field IS, not how it is assembled. The look itself comes
// from the `--field-*` variables in globals.css, not from here.

/**
 * The small-caps label the forms put ABOVE a field (`<label className=
 * {fieldLabel}>`), instead of the field's own `label` prop.
 */
export const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium pl-1 mb-1.5";

/**
 * A suffix inside a `fieldLabel`, like "(optional)": sentence case, normal
 * tracking, so it reads as an aside to the label rather than part of it.
 */
export const fieldLabelSuffix = "font-normal normal-case tracking-normal";

interface FieldChrome {
  id?: string;
  name?: string;
  label?: ReactNode;
  description?: ReactNode;
  errorMessage?: ReactNode;
  isInvalid?: boolean;
  isRequired?: boolean;
  isDisabled?: boolean;
  isReadOnly?: boolean;
  "aria-label"?: string;
  /** Root element. */
  className?: string;
}

type NativeInputProps = Omit<
  ComponentProps<typeof Input>,
  | "value"
  | "defaultValue"
  | "onChange"
  | "onBlur"
  | "className"
  | "id"
  | "name"
  | "ref"
  | "size"
>;

export interface TextInputProps extends FieldChrome, NativeInputProps {
  value?: string | number | null;
  defaultValue?: string;
  /** The value, as a string. */
  onValueChange?: (value: string) => void;
  /** The DOM change event — what react-hook-form's `field.onChange` takes. */
  onChange?: ChangeEventHandler<HTMLInputElement>;
  onBlur?: FocusEventHandler<HTMLInputElement>;
  onKeyDown?: KeyboardEventHandler<HTMLInputElement>;
  ref?: Ref<HTMLInputElement>;
  startContent?: ReactNode;
  endContent?: ReactNode;
  /** Adds a clear button once the field has a value. */
  isClearable?: boolean;
  onClear?: () => void;
  size?: "sm" | "md";
  inputClassName?: string;
}

export function TextInput({
  id,
  name,
  label,
  description,
  errorMessage,
  isInvalid,
  isRequired,
  isDisabled,
  isReadOnly,
  "aria-label": ariaLabel,
  className,
  value,
  defaultValue,
  onValueChange,
  onChange,
  startContent,
  endContent,
  isClearable,
  onClear,
  size = "md",
  inputClassName,
  type,
  autoFocus,
  autoComplete,
  ...inputProps
}: TextInputProps) {
  const hasValue = value != null && String(value) !== "";
  const clear = isClearable && hasValue && !isDisabled && !isReadOnly;
  const grouped = startContent != null || endContent != null || isClearable;
  const sizeClass = size === "sm" ? "min-h-8 py-1 text-sm" : "";
  const input = { ...inputProps, onChange };

  return (
    <TextField
      id={id}
      name={name}
      type={type}
      autoFocus={autoFocus}
      autoComplete={autoComplete}
      // Controlled whenever the caller passes `value` at all — a null from a
      // form library means "empty", not "uncontrolled".
      value={value === undefined ? undefined : String(value ?? "")}
      defaultValue={defaultValue}
      onChange={onValueChange}
      isInvalid={isInvalid}
      isRequired={isRequired}
      isDisabled={isDisabled}
      isReadOnly={isReadOnly}
      aria-label={ariaLabel}
      fullWidth
      className={className}
    >
      {label != null && <Label>{label}</Label>}
      {grouped ? (
        <InputGroup fullWidth className={cn(size === "sm" && "min-h-8")}>
          {startContent != null && (
            <InputGroup.Prefix className="border-0 ps-3 pe-0 text-default-400">
              {startContent}
            </InputGroup.Prefix>
          )}
          <InputGroup.Input
            {...input}
            className={cn(sizeClass, startContent != null && "ps-2", inputClassName)}
          />
          {(clear || endContent != null) && (
            <InputGroup.Suffix className="gap-1 border-0 pe-2 text-default-400">
              {clear && (
                <CloseButton
                  aria-label={i18n.t("common:actions.clear")}
                  onPress={() => {
                    onValueChange?.("");
                    onClear?.();
                  }}
                />
              )}
              {endContent}
            </InputGroup.Suffix>
          )}
        </InputGroup>
      ) : (
        <Input {...input} className={cn(sizeClass, inputClassName)} />
      )}
      {description != null && <Description>{description}</Description>}
      <FieldError>{errorMessage}</FieldError>
    </TextField>
  );
}

const parseNumber = (text: string): number | null => {
  const n = text.trim() === "" ? NaN : Number(text);
  return Number.isNaN(n) ? null : n;
};

/**
 * A decimal number in a form that holds numbers. The TEXT is kept here, never
 * redrawn from the number (#541): `45.470` and `-0` are the numbers 45.47 and
 * 0 on the way to `45.4705` and `-0.1`, and a field redrawn from them loses
 * the zero, or the sign, while it is being typed. `null` = empty.
 */
export function NumberInput({
  value,
  onValueChange,
  ...props
}: Omit<TextInputProps, "value" | "defaultValue" | "onChange" | "onValueChange" | "type" | "step"> & {
  value: number | null | undefined;
  onValueChange: (value: number | null) => void;
}) {
  const [text, setText] = useState(value == null ? "" : String(value));
  // Another number from outside (the form was reset): draw that one.
  if (parseNumber(text) !== (value ?? null)) setText(value == null ? "" : String(value));
  return (
    <TextInput
      {...props}
      type="number"
      step="any"
      value={text}
      onValueChange={(next) => {
        setText(next);
        onValueChange(parseNumber(next));
      }}
    />
  );
}

type NativeTextAreaProps = Omit<
  ComponentProps<typeof TextArea>,
  "value" | "defaultValue" | "onChange" | "onBlur" | "className" | "id" | "name" | "ref"
>;

export interface TextAreaInputProps extends FieldChrome, NativeTextAreaProps {
  value?: string | null;
  onValueChange?: (value: string) => void;
  onChange?: ChangeEventHandler<HTMLTextAreaElement>;
  onBlur?: FocusEventHandler<HTMLTextAreaElement>;
  ref?: Ref<HTMLTextAreaElement>;
  /** Initial height in rows; the field grows with its content from there. */
  minRows?: number;
  inputClassName?: string;
}

export function TextAreaInput({
  id,
  name,
  label,
  description,
  errorMessage,
  isInvalid,
  isRequired,
  isDisabled,
  isReadOnly,
  "aria-label": ariaLabel,
  className,
  value,
  onValueChange,
  onChange,
  minRows = 3,
  inputClassName,
  ...textAreaProps
}: TextAreaInputProps) {
  return (
    <TextField
      id={id}
      name={name}
      value={value ?? ""}
      onChange={onValueChange}
      isInvalid={isInvalid}
      isRequired={isRequired}
      isDisabled={isDisabled}
      isReadOnly={isReadOnly}
      aria-label={ariaLabel}
      fullWidth
      className={className}
    >
      {label != null && <Label>{label}</Label>}
      <TextArea
        {...textAreaProps}
        onChange={onChange}
        rows={minRows}
        // `field-sizing: content` ignores `rows`, so the floor is a
        // min-height of minRows lines plus HeroUI's .textarea chrome (py-2
        // and a 1px border): one row is its own 38px, three rows is three
        // lines tall, and the field still grows with its content from there.
        style={{ minHeight: `calc(${minRows}lh + 1rem + 2px)`, ...textAreaProps.style }}
        className={cn("field-sizing-content resize-none", inputClassName)}
      />
      {description != null && <Description>{description}</Description>}
      <FieldError>{errorMessage}</FieldError>
    </TextField>
  );
}

interface SelectBaseProps extends FieldChrome {
  placeholder?: string;
  /** Leading icon inside the trigger. */
  startContent?: ReactNode;
  /** Adds a clear button once something is selected. */
  isClearable?: boolean;
  /** Replaces the selected item's own content in the trigger. */
  renderValue?: () => ReactNode;
  size?: "sm" | "md";
  triggerClassName?: string;
  children: ReactNode;
}

export interface SingleSelectProps extends SelectBaseProps {
  selectionMode?: "single";
  value: Key | null;
  onChange: (value: Key | null) => void;
}

export interface MultiSelectProps extends SelectBaseProps {
  selectionMode: "multiple";
  value: Key[];
  onChange: (value: Key[]) => void;
}

const valueText = "block min-w-0 flex-1 truncate";

export function SelectInput(props: SingleSelectProps | MultiSelectProps) {
  const {
    id,
    name,
    label,
    description,
    errorMessage,
    isInvalid,
    isRequired,
    isDisabled,
    "aria-label": ariaLabel,
    className,
    placeholder,
    startContent,
    isClearable,
    renderValue,
    size = "md",
    triggerClassName,
    children,
  } = props;
  const hasValue = Array.isArray(props.value)
    ? props.value.length > 0
    : props.value != null;

  const body = (
    <>
      {label != null && <Label>{label}</Label>}
      <Select.Trigger
        className={cn("gap-2", size === "sm" && "min-h-8 py-1", triggerClassName)}
      >
        {startContent != null && (
          <span className="flex shrink-0 items-center">{startContent}</span>
        )}
        {/* One row whatever the value is. The selected item is rendered
            from its own content (SelectItem: startContent, then the
            label block), so the slot is a flex row: a block value would
            put the icon on a line of its own and grow the trigger to two
            lines. Text values (placeholder, a multiple selection's joined
            names, renderValue) go in a truncating span, because a flex
            container can't ellipsize a bare text node. The description
            belongs to the list, not to the trigger. */}
        <Select.Value className="flex min-w-0 flex-1 items-center gap-2 text-start text-sm [&_[data-slot=description]]:hidden">
          {({ defaultChildren, isPlaceholder, selectedText }) => {
            if (renderValue && hasValue) return <span className={valueText}>{renderValue()}</span>;
            if (isPlaceholder) return <span className={valueText}>{defaultChildren}</span>;
            if (props.selectionMode === "multiple") {
              return <span className={valueText}>{selectedText}</span>;
            }
            return defaultChildren;
          }}
        </Select.Value>
        {isClearable && hasValue && <Select.ClearButton />}
        <Select.Indicator />
      </Select.Trigger>
      {description != null && <Description>{description}</Description>}
      <FieldError>{errorMessage}</FieldError>
      <Select.Popover className="max-w-[calc(100vw-2rem)] border border-foreground/[0.08] bg-content1/95 backdrop-blur-xl">
        <ListBox>{children}</ListBox>
      </Select.Popover>
    </>
  );

  const common = {
    id,
    name,
    placeholder: placeholder ?? "",
    isInvalid,
    isRequired,
    isDisabled,
    "aria-label": ariaLabel,
    fullWidth: true,
    className,
  };

  return props.selectionMode === "multiple" ? (
    <Select
      {...common}
      selectionMode="multiple"
      value={props.value}
      onChange={(v) => props.onChange(v as Key[])}
    >
      {body}
    </Select>
  ) : (
    <Select
      {...common}
      value={props.value}
      onChange={(v) => props.onChange(v as Key | null)}
    >
      {body}
    </Select>
  );
}

export interface SelectItemProps {
  id: Key;
  textValue: string;
  children?: ReactNode;
  startContent?: ReactNode;
  endContent?: ReactNode;
  description?: ReactNode;
  className?: string;
  isDisabled?: boolean;
}

export function SelectItem({
  id,
  textValue,
  children,
  startContent,
  endContent,
  description,
  className,
  isDisabled,
}: SelectItemProps) {
  return (
    <ListBox.Item
      id={id}
      textValue={textValue}
      className={className}
      isDisabled={isDisabled}
    >
      {startContent}
      <div className="flex min-w-0 flex-1 flex-col">
        <Label className="max-w-full truncate font-normal">{children ?? textValue}</Label>
        {description != null && <Description>{description}</Description>}
      </div>
      {endContent}
      <ListBox.ItemIndicator />
    </ListBox.Item>
  );
}

export interface ToggleSwitchProps {
  isSelected: boolean;
  onValueChange: (isSelected: boolean) => void;
  isDisabled?: boolean;
  size?: "sm" | "md" | "lg";
  "aria-label"?: string;
  "aria-describedby"?: string;
  /** Icon drawn inside the thumb. */
  thumbIcon?: (state: { isSelected: boolean }) => ReactNode;
  className?: string;
  children?: ReactNode;
}

export function ToggleSwitch({
  isSelected,
  onValueChange,
  isDisabled,
  size = "md",
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedby,
  thumbIcon,
  className,
  children,
}: ToggleSwitchProps) {
  return (
    <Switch
      isSelected={isSelected}
      onChange={onValueChange}
      isDisabled={isDisabled}
      size={size}
      className={className}
      // Here, not on the content: only the field hands it to the input.
      aria-label={ariaLabel}
      aria-describedby={ariaDescribedby}
    >
      <Switch.Content>
        <Switch.Control>
          <Switch.Thumb>
            {thumbIcon && (
              <Switch.Icon>{thumbIcon({ isSelected })}</Switch.Icon>
            )}
          </Switch.Thumb>
        </Switch.Control>
        {children}
      </Switch.Content>
    </Switch>
  );
}

/** A list that is asked for while one types (`useChoices`) instead of being
 *  here whole: `items` are its first rows and the picked one. */
export interface RemoteItems {
  /** What is looked for: "" while nothing is, the picked one's own name included. */
  q: string;
  /** The rows are an older text's, or none has come yet. */
  searching: boolean;
  /** Why it can't be asked, in words. */
  problem: string | null;
  /** As many as are ever shown: a longer text may find others. */
  more: boolean;
  /** Whether a row is an answer to `q`, and not only the picked one. */
  offered: (key: string) => boolean;
  onText: (text: string) => void;
  onOpen: () => void;
}

/** With nothing typed and everything answered: no row means there is none. A
 *  list that is here whole always is. */
export const nothingToOffer = (remote: RemoteItems | undefined) =>
  !remote || (!remote.q && !remote.searching && !remote.problem && !remote.more);

export interface ComboBoxInputProps<T extends object> {
  items: T[];
  /** `items` come from the API, which does the filtering. */
  remote?: RemoteItems;
  getKey: (item: T) => string;
  /** What the input shows once the item is picked ("10.10.0.0/24 · VLAN
   *  10"). Typing filters on it AND on `searchText`. */
  getLabel: (item: T) => string;
  /** Extra words the user may type to find the item (a site name). */
  searchText?: (item: T) => string;
  /** Fills the option's title slot; defaults to the label. */
  getTitle?: (item: T) => ReactNode;
  getDescription?: (item: T) => ReactNode | null | undefined;
  /** What stands at the right end of an option (a badge). */
  getEndContent?: (item: T) => ReactNode;
  /** The heading an option goes under, null for the first ones, under none.
   *  Items come in group order. */
  getGroup?: (item: T) => string | null;
  selectedKey: string | null;
  onSelectionChange: (key: string | null) => void;
  /** Controlled text, for a picker that clears itself after a pick. */
  inputValue?: string;
  onInputChange?: (value: string) => void;
  placeholder?: string;
  isDisabled?: boolean;
  isRequired?: boolean;
  isInvalid?: boolean;
  errorMessage?: ReactNode;
  /** Adds a clear button once something is picked. */
  onClear?: () => void;
  id?: string;
  "aria-label"?: string;
  className?: string;
  inputClassName?: string;
}

// React Aria's ListBox renders items in normal block flow, so margin,
// padding and min-height behave. `pe-8` keeps the text clear of the
// selected-item checkmark, which HeroUI 3 positions absolutely.
const comboItemClass = [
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

/** Every word typed, wherever it is: "vlan 10 bravo" finds
 *  "10.10.0.0/24 · VLAN 10" at Bravo HQ. The `·` of a label is not a word. */
function matchesWords(haystack: string, query: string) {
  const h = haystack.toLocaleLowerCase();
  return query
    .toLocaleLowerCase()
    .split(/[\s·]+/)
    .every((w) => h.includes(w));
}

/**
 * A searchable single-select: HeroUI 3's ComboBox shell (input, clear,
 * trigger, popover, list) the one way the forms lay it out, so the
 * `--field-*` look applies. The entity pickers (`EntityAutocomplete`,
 * `EntityMultiPicker`) are built on it.
 */
export function ComboBoxInput<T extends object>({
  items,
  remote,
  getKey,
  getLabel,
  searchText,
  getTitle,
  getDescription,
  getEndContent,
  getGroup,
  selectedKey,
  onSelectionChange,
  inputValue,
  onInputChange,
  placeholder,
  isDisabled,
  isRequired,
  isInvalid,
  errorMessage,
  onClear,
  id,
  "aria-label": ariaLabel,
  className,
  inputClassName,
}: ComboBoxInputProps<T>) {
  // The option's textValue is the label (it is what the input shows after a
  // pick); the filter gets only that string back, so it looks the search
  // words up by label. Two items sharing a label share their words.
  const words = new Map<string, string>();
  for (const it of items) {
    const label = getLabel(it);
    words.set(label, `${words.get(label) ?? ""} ${label} ${searchText?.(it) ?? ""}`);
  }
  const showClear = !!onClear && selectedKey != null && !isDisabled;
  // The field gone with its text: what is looked for goes too.
  const onText = remote?.onText;
  useEffect(() => () => onText?.(""), [onText]);
  const offered = remote && new Set(items.filter((it) => remote.offered(getKey(it))).map(getLabel));
  const filter = (text: string, query: string) => {
    // The older rows are narrowed here while the new ones come.
    if (!remote || (remote.q && remote.searching)) return matchesWords(words.get(text) ?? text, query);
    return !remote.q || offered!.has(text);
  };
  const noRows = () => {
    if (remote?.problem) return remote.problem;
    if (remote?.searching) return i18n.t("layout:picker.searching");
    return i18n.t(remote?.more ? "layout:picker.moreByTyping" : "layout:picker.noMatches");
  };
  const note = remote && items.length > 0 && (remote.problem ?? (remote.more ? i18n.t("layout:picker.moreByTyping") : null));
  const option = (item: T) => (
    <SelectItem
      key={getKey(item)}
      id={getKey(item)}
      textValue={getLabel(item)}
      description={getDescription?.(item) ?? undefined}
      endContent={getEndContent?.(item)}
      className={comboItemClass}
    >
      {getTitle ? getTitle(item) : getLabel(item)}
    </SelectItem>
  );
  const groups = getGroup && [...new Set(items.map(getGroup))];

  return (
    <ComboBox
      id={id}
      aria-label={ariaLabel}
      defaultItems={groups ? undefined : items}
      selectedKey={selectedKey}
      onSelectionChange={(key) => onSelectionChange(key == null ? null : String(key))}
      inputValue={inputValue}
      onInputChange={(text) => {
        onInputChange?.(text);
        onText?.(text);
      }}
      onOpenChange={(open) => open && remote?.onOpen()}
      defaultFilter={filter}
      isDisabled={isDisabled}
      isRequired={isRequired}
      isInvalid={isInvalid}
      // Keep the popover open on a query with no match, so "No matches"
      // shows instead of the list silently closing.
      allowsEmptyCollection
      fullWidth
      className={className}
    >
      <ComboBox.InputGroup>
        <Input
          placeholder={placeholder}
          className={cn("text-sm placeholder:font-sans placeholder:text-default-500", showClear && "!pe-14", inputClassName)}
        />
        {showClear && (
          <CloseButton
            aria-label={i18n.t("common:actions.clear")}
            onPress={onClear}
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
          className="max-h-64 overflow-y-auto p-2"
          renderEmptyState={() => <div className="px-3 py-2 text-sm text-default-500">{noRows()}</div>}
        >
          {groups
            ? groups.map((group) => (
                <ListBox.Section key={group ?? ""} aria-label={group ? undefined : ariaLabel}>
                  {group && <Header className="px-1 pt-2 text-xs font-medium text-default-500">{group}</Header>}
                  {items.filter((it) => getGroup!(it) === group).map(option)}
                </ListBox.Section>
              ))
            : option}
        </ListBox>
        {note && <p className="border-t border-foreground/[0.06] px-3 py-2 text-[11px] text-default-500">{note}</p>}
      </ComboBox.Popover>
    </ComboBox>
  );
}
