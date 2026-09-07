import { useEffect, useState } from "react";
import {
  Button,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Select,
  SelectItem,
  Textarea,
  Tooltip,
} from "@heroui/react";
import { useForm, Controller, useWatch } from "react-hook-form";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Eye, EyeOff, Trash2 } from "lucide-react";
import { format, formatDistanceToNow } from "date-fns";

import {
  Wifi,
  WifiCreate,
  WIFI_BANDS,
  WIFI_SECURITY,
} from "@/api/schemas";
import { createWifi, updateWifi, deleteWifi } from "@/api/endpoints/wifis";
import { ApiError } from "@/api/client";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { UuidChip } from "@/components/common/UuidChip";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { copyToClipboard } from "@/lib/utils";

interface WifiFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  wifi?: Wifi | null;
  /** Fired with the freshly created Wi-Fi after a successful CREATE only. */
  onCreated?: (wifi: Wifi) => void;
}

interface FormValues {
  ssid: string;
  description: string;
  password: string;
  bands: string[];
  security: string; // "" means none
}

const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1 mb-1.5";

const inputClassNames = {
  inputWrapper:
    "bg-foreground/[0.03] border-foreground/[0.08] data-[hover=true]:border-foreground/[0.15] group-data-[focus=true]:border-primary/70 group-data-[focus=true]:bg-foreground/[0.05] data-[focus-visible=true]:!ring-0 data-[focus-visible=true]:!ring-offset-0 shadow-none",
  input: "text-sm placeholder:text-default-500",
};

const selectClassNames = {
  trigger:
    "bg-foreground/[0.03] border border-foreground/[0.08] data-[hover=true]:border-foreground/[0.15] data-[focus=true]:border-primary/70 data-[focus=true]:bg-foreground/[0.05] data-[focus-visible=true]:!ring-0 data-[focus-visible=true]:!ring-offset-0 shadow-none",
  popoverContent:
    "bg-content1/95 border border-foreground/[0.08] backdrop-blur-xl",
};

const emptyForm = (): FormValues => ({
  ssid: "",
  description: "",
  password: "",
  bands: [],
  security: "",
});

const fromWifi = (w: Wifi): FormValues => ({
  ssid: w.ssid,
  description: w.description ?? "",
  password: w.password ?? "",
  bands: (w.band ?? "")
    .split(",")
    .map((b) => b.trim())
    .filter((b) => b.length > 0),
  security: w.security ?? "",
});

function buildPayload(values: FormValues): WifiCreate {
  return {
    ssid: values.ssid.trim(),
    description: values.description.trim() || null,
    password: values.password === "" ? null : values.password,
    band: values.bands.length > 0 ? values.bands.join(", ") : null,
    security: values.security
      ? (values.security as (typeof WIFI_SECURITY)[number])
      : null,
  };
}

function formatApiError(err: unknown): string {
  if (err instanceof ApiError && err.status === 422 && err.detail) {
    const detailArr = (err.detail as { detail?: unknown }).detail;
    if (Array.isArray(detailArr)) {
      return detailArr
        .map((d: { loc?: unknown; msg?: string }) => {
          const loc = Array.isArray(d.loc) ? d.loc[d.loc.length - 1] : "field";
          return `${loc}: ${d.msg}`;
        })
        .join("  ·  ");
    }
  }
  if (err instanceof Error) return err.message;
  return "Unknown error";
}

export function WifiFormModal({
  isOpen,
  onClose,
  wifi,
  onCreated,
}: WifiFormModalProps) {
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const isEdit = !!wifi;

  const {
    control,
    handleSubmit,
    reset,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({ defaultValues: emptyForm() });

  // Password and security imply each other (the API enforces the same
  // rule on the merged row). Rather than reporting the invalid state
  // after a submit, the form keeps it unreachable: with a password the
  // security select is required, and clearing the password clears and
  // disables it — an open network is the only shape without a scheme.
  const password = useWatch({ control, name: "password" });
  const hasPassword = !!password;
  useEffect(() => {
    if (!hasPassword) setValue("security", "", { shouldValidate: true });
  }, [hasPassword, setValue]);

  // A row stored before the rule existed can hold a security type with no
  // password. The effect above clears it — which is what makes the row
  // saveable at all — so say it out loud instead of dropping it quietly.
  const droppedSecurity = !hasPassword && !!wifi?.security ? wifi.security : null;
  const securityHint = droppedSecurity
    ? `Saved as ${droppedSecurity} but with no password — saving now stores it as open. Enter the password to keep it.`
    : hasPassword
      ? undefined
      : "Set a password to choose a security type";

  const [showPw, setShowPw] = useState(false);
  const [pwCopied, setPwCopied] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  useEffect(() => {
    if (isOpen) {
      reset(wifi ? fromWifi(wifi) : emptyForm());
      setShowPw(false);
      setPwCopied(false);
    }
  }, [isOpen, wifi, reset]);

  const mutation = useMutation({
    mutationFn: async (values: FormValues) => {
      const payload = buildPayload(values);
      return isEdit ? updateWifi(wifi!.id, payload) : createWifi(payload);
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["wifis"] });
      if (!isEdit) onCreated?.(data);
      onClose();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async () => deleteWifi(wifi!.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["wifis"] });
      queryClient.invalidateQueries({ queryKey: ["networks"] });
      setConfirmDeleteOpen(false);
      onClose();
    },
  });

  const onDeleteClick = () => {
    if (wifi) setConfirmDeleteOpen(true);
  };

  return (
    <>
      <Modal
        isOpen={isOpen}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        backdrop="blur"
        size="xl"
        placement="center"
        scrollBehavior="inside"
        classNames={{
          base: "my-0 sm:my-8 rounded-none sm:rounded-large h-[100dvh] sm:h-auto max-h-[100dvh] sm:max-h-[85vh] bg-content1/95 border border-foreground/[0.08]",
          wrapper: "items-end sm:items-center !p-0 sm:p-4",
          backdrop: "bg-background/70 backdrop-blur-md",
          header: "border-b border-foreground/[0.06] pt-safe-modal sm:!pt-3",
          footer: "border-t border-foreground/[0.06] pb-safe-modal sm:!pb-3",
          closeButton: "hover:bg-foreground/[0.06] top-safe-modal sm:!top-2",
        }}
      >
        <ModalContent>
          {(close) => (
            <>
              <ModalHeader className="flex flex-col gap-2 pb-4">
                <span className="text-[10px] uppercase tracking-[0.22em] text-primary-300 font-medium">
                  {isEdit ? "Edit Wi-Fi" : "New Wi-Fi"}
                </span>
                <span className="text-xl font-semibold tracking-tight leading-tight">
                  {isEdit ? wifi!.ssid : "Add a new Wi-Fi network"}
                </span>
                {isEdit && wifi && (
                  <div className="pt-0.5">
                    <UuidChip value={wifi.id} truncate={false} />
                  </div>
                )}
              </ModalHeader>

              <ModalBody className="py-5">
                <form
                  id="wifi-form"
                  onSubmit={handleSubmit((values) => mutation.mutate(values))}
                  className="space-y-5"
                >
                  {/* SSID */}
                  <div>
                    <label htmlFor="wifi-ssid" className={fieldLabel}>
                      SSID
                    </label>
                    <Controller
                      control={control}
                      name="ssid"
                      rules={{
                        required: "SSID is required",
                        validate: (v) =>
                          new TextEncoder().encode(v).length <= 32 ||
                          "SSID must be at most 32 bytes UTF-8",
                      }}
                      render={({ field }) => (
                        <Input
                          {...field}
                          id="wifi-ssid"
                          aria-label="SSID"
                          variant="bordered"
                          radius="md"
                          isRequired
                          isInvalid={!!errors.ssid}
                          errorMessage={errors.ssid?.message}
                          classNames={inputClassNames}
                          autoCapitalize="off"
                          autoCorrect="off"
                          spellCheck="false"
                        />
                      )}
                    />
                  </div>

                  {/* Description */}
                  <div>
                    <label htmlFor="wifi-description" className={fieldLabel}>
                      Description{" "}
                      <span className="text-default-500 normal-case tracking-normal">
                        (optional)
                      </span>
                    </label>
                    <Controller
                      control={control}
                      name="description"
                      render={({ field }) => (
                        <Textarea
                          {...field}
                          id="wifi-description"
                          aria-label="Description"
                          minRows={2}
                          variant="bordered"
                          radius="md"
                          classNames={inputClassNames}
                        />
                      )}
                    />
                  </div>

                  {/* Password */}
                  <div>
                    <label htmlFor="wifi-password" className={fieldLabel}>
                      Password{" "}
                      <span className="text-default-500 normal-case tracking-normal">
                        (optional)
                      </span>
                    </label>
                    <Controller
                      control={control}
                      name="password"
                      render={({ field }) => (
                        <Input
                          {...field}
                          id="wifi-password"
                          type={showPw ? "text" : "password"}
                          aria-label="Password"
                          variant="bordered"
                          radius="md"
                          autoComplete="off"
                          endContent={
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={async () => {
                                  if (!field.value) return;
                                  const ok = await copyToClipboard(field.value);
                                  if (ok) {
                                    setPwCopied(true);
                                    setTimeout(() => setPwCopied(false), 1500);
                                  }
                                }}
                                disabled={!field.value}
                                className="text-default-400 hover:text-default-200 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                                aria-label="Copy password"
                                title="Copy password"
                              >
                                {pwCopied ? (
                                  <Check size={16} className="text-success" />
                                ) : (
                                  <Copy size={16} />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => setShowPw((v) => !v)}
                                className="text-default-400 hover:text-default-200 transition-colors"
                                aria-label={
                                  showPw ? "Hide password" : "Show password"
                                }
                              >
                                {showPw ? <EyeOff size={16} /> : <Eye size={16} />}
                              </button>
                            </div>
                          }
                          classNames={inputClassNames}
                        />
                      )}
                    />
                  </div>

                  {/* Security + Bands */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="wifi-security" className={fieldLabel}>
                        Security
                      </label>
                      <Controller
                        control={control}
                        name="security"
                        rules={{
                          validate: (v) =>
                            !hasPassword ||
                            !!v ||
                            "Pick a security type when a password is set",
                        }}
                        render={({ field }) => (
                          <Select
                            id="wifi-security"
                            aria-label="Security"
                            placeholder={
                              hasPassword ? "Required" : "None (open)"
                            }
                            selectedKeys={field.value ? [field.value] : []}
                            onSelectionChange={(keys) => {
                              const k = Array.from(keys)[0];
                              field.onChange(k ? String(k) : "");
                            }}
                            variant="bordered"
                            radius="md"
                            isRequired={hasPassword}
                            isDisabled={!hasPassword}
                            isInvalid={!!errors.security}
                            errorMessage={errors.security?.message}
                            description={securityHint}
                            classNames={selectClassNames}
                          >
                            {WIFI_SECURITY.map((s) => (
                              <SelectItem key={s}>{s}</SelectItem>
                            ))}
                          </Select>
                        )}
                      />
                    </div>
                    <div>
                      <label htmlFor="wifi-bands" className={fieldLabel}>
                        Bands
                      </label>
                      <Controller
                        control={control}
                        name="bands"
                        render={({ field }) => (
                          <Select
                            id="wifi-bands"
                            aria-label="Bands"
                            placeholder="Select"
                            selectionMode="multiple"
                            selectedKeys={new Set(field.value)}
                            onSelectionChange={(keys) => {
                              field.onChange(
                                Array.from(keys).map((k) => String(k))
                              );
                            }}
                            variant="bordered"
                            radius="md"
                            classNames={selectClassNames}
                          >
                            {WIFI_BANDS.map((b) => (
                              <SelectItem key={b}>{b}</SelectItem>
                            ))}
                          </Select>
                        )}
                      />
                    </div>
                  </div>

                  {mutation.isError && (
                    <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger">
                      {formatApiError(mutation.error)}
                    </div>
                  )}

                  {isEdit && wifi && (
                    <div className="pt-4 mt-1 border-t border-foreground/[0.05] grid grid-cols-2 gap-4">
                      <Tooltip
                        content={format(new Date(wifi.created_at), "PPpp")}
                        delay={300}
                        radius="md"
                        classNames={{
                          content:
                            "bg-content1/95 border border-foreground/[0.08]",
                        }}
                      >
                        <div className="flex flex-col gap-1 cursor-default">
                          <span className="text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium">
                            Created
                          </span>
                          <span className="text-sm text-default-500 leading-tight">
                            {formatDistanceToNow(new Date(wifi.created_at), {
                              addSuffix: true,
                            })}
                          </span>
                        </div>
                      </Tooltip>
                      <Tooltip
                        content={format(new Date(wifi.updated_at), "PPpp")}
                        delay={300}
                        radius="md"
                        classNames={{
                          content:
                            "bg-content1/95 border border-foreground/[0.08]",
                        }}
                      >
                        <div className="flex flex-col gap-1 cursor-default">
                          <span className="text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium">
                            Updated
                          </span>
                          <span className="text-sm text-default-500 leading-tight">
                            {formatDistanceToNow(new Date(wifi.updated_at), {
                              addSuffix: true,
                            })}
                          </span>
                        </div>
                      </Tooltip>
                    </div>
                  )}
                </form>
              </ModalBody>

              <ModalFooter className="pt-4 flex items-center justify-between">
                <div>
                  {isEdit && (
                    <ReadOnlyTooltip show={!canWrite}>
                      <Button
                        type="button"
                        variant="light"
                        color="danger"
                        className="!rounded-2xl"
                        startContent={<Trash2 size={14} />}
                        isLoading={deleteMutation.isPending}
                        isDisabled={!canWrite}
                        onPress={onDeleteClick}
                      >
                        Delete
                      </Button>
                    </ReadOnlyTooltip>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    variant="light"
                    className="!rounded-2xl"
                    onPress={close}
                  >
                    Cancel
                  </Button>
                  <ReadOnlyTooltip show={!canWrite}>
                    <Button
                      type="submit"
                      form="wifi-form"
                      color="primary"
                      className="!rounded-2xl shadow-glow-sm font-medium"
                      isLoading={isSubmitting || mutation.isPending}
                      isDisabled={!canWrite}
                    >
                      {isEdit ? "Save changes" : "Create Wi-Fi"}
                    </Button>
                  </ReadOnlyTooltip>
                </div>
              </ModalFooter>
            </>
          )}
        </ModalContent>
      </Modal>

      <ConfirmDialog
        isOpen={confirmDeleteOpen}
        onClose={() => setConfirmDeleteOpen(false)}
        onConfirm={() => deleteMutation.mutate()}
        title={wifi ? `Delete "${wifi.ssid}"?` : "Delete Wi-Fi?"}
        description={
          <>
            Networks currently linked to this Wi-Fi will be{" "}
            <span className="text-foreground font-medium">unlinked</span> but
            not deleted. This action cannot be undone.
          </>
        }
        confirmLabel="Delete Wi-Fi"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMutation.isPending}
      />
    </>
  );
}
