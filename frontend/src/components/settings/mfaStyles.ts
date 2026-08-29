// Shared look for the MFA modals — mirrors the other modals in the app
// (SettingsModal, BondFormModal) so the flow doesn't feel bolted on.

export const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1 mb-1.5";

export const inputClassNames = {
  inputWrapper:
    "bg-foreground/[0.03] border-foreground/[0.08] data-[hover=true]:border-foreground/[0.15] group-data-[focus=true]:border-primary/70 group-data-[focus=true]:bg-foreground/[0.05] data-[focus-visible=true]:!ring-0 data-[focus-visible=true]:!ring-offset-0 shadow-none",
  input: "text-sm placeholder:text-default-500",
};

export const modalClassNames = {
  base: "my-0 sm:my-8 rounded-none sm:rounded-large h-[100dvh] sm:h-auto max-h-[100dvh] sm:max-h-[85vh] bg-content1/95 border border-foreground/[0.08]",
  wrapper: "items-end sm:items-center !p-0 sm:p-4",
  backdrop: "bg-background/70 backdrop-blur-md",
  header: "border-b border-foreground/[0.06] pt-safe-modal sm:!pt-3",
  footer: "border-t border-foreground/[0.06] pb-safe-modal sm:!pb-3",
  closeButton: "hover:bg-foreground/[0.06] top-safe-modal sm:!top-2",
};

export const codeInputClassNames = {
  ...inputClassNames,
  input: `${inputClassNames.input} font-mono tracking-[0.3em]`,
};
