import { useEffect } from "react";
import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";

import {
  ApplianceKind,
  AppliancePort,
  PortMedia,
  PortRole,
  PortSpeed,
  PORT_MEDIA,
  PORT_ROLES,
  PORT_SPEEDS,
} from "@/api/schemas";
import {
  createAppliancePort,
  updateAppliancePort,
} from "@/api/endpoints/appliances";
import { ApiError } from "@/api/client";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { Button } from "@/components/ui/Button";
import {
  SelectInput,
  SelectItem,
  TextInput,
  ToggleSwitch,
} from "@/components/ui/fields";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { isIntrinsicUplink, portName } from "@/lib/ports";

interface AppliancePortFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  applianceId: string;
  // Parent appliance kind — gates the "WAN" role, which only routers may use.
  applianceKind: ApplianceKind;
  port?: AppliancePort | null;
}

const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1 mb-1.5";

const ROLE_LABEL: Record<PortRole, string> = {
  access: "Access",
  uplink: "Uplink",
  wan: "WAN",
  mgmt: "Management",
};

const FormSchema = z.object({
  number: z
    .string()
    .min(1, "Port number is required")
    .refine((v) => /^\d+$/.test(v), "Must be a whole number"),
  label: z.string().max(120, "Max 120 characters"),
  speed: z.string(),
  media: z.string(),
  role: z.enum(PORT_ROLES),
  poe: z.boolean(),
});

type FormValues = z.infer<typeof FormSchema>;

const emptyForm = (): FormValues => ({
  number: "",
  label: "",
  speed: "",
  media: "",
  role: "access",
  poe: false,
});

const fromPort = (p: AppliancePort): FormValues => ({
  number: String(p.number),
  label: p.label ?? "",
  speed: p.speed ?? "",
  media: p.media ?? "",
  role: p.role,
  poe: p.poe,
});

function formatApiError(err: unknown): string {
  if (err instanceof ApiError && err.status === 409) {
    return "A port with this number already exists on this appliance.";
  }
  if (err instanceof Error) return err.message;
  return "Unknown error";
}

export function AppliancePortFormModal({
  isOpen,
  onClose,
  applianceId,
  applianceKind,
  port,
}: AppliancePortFormModalProps) {
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const isEdit = !!port;
  // The AP's built-in uplink keeps port 0 / role uplink (the API refuses a
  // change); the rest of the fields stay editable.
  const isIntrinsic = !!port && isIntrinsicUplink(port, applianceKind);

  // WAN is router-only (matches the backend 422). Keep the current value in
  // the list when editing a port that is already WAN, so the Select can't end
  // up empty even in the unexpected case of a WAN port on a non-router.
  const roleOptions = PORT_ROLES.filter(
    (r) => r !== "wan" || applianceKind === "router" || port?.role === "wan",
  );

  const {
    control,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    resolver: zodResolver(FormSchema),
    defaultValues: emptyForm(),
  });

  useEffect(() => {
    if (isOpen) reset(port ? fromPort(port) : emptyForm());
  }, [isOpen, port, reset]);

  const mutation = useMutation({
    mutationFn: async (values: FormValues) => {
      const body = {
        number: parseInt(values.number, 10),
        label: values.label.trim() || null,
        speed: (values.speed || null) as PortSpeed | null,
        media: (values.media || null) as PortMedia | null,
        role: values.role,
        poe: values.poe,
      };
      return isEdit
        ? updateAppliancePort(applianceId, port!.id, body)
        : createAppliancePort(applianceId, body);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["appliances"] });
      queryClient.invalidateQueries({ queryKey: ["appliance", applianceId] });
      // A cabled host interface shows the port's number, label and role.
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      onClose();
    },
  });

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="lg"
    >
      {(close) => (
        <>
          <ModalHeader className="flex flex-col gap-0.5 pb-4">
            <span className="text-[10px] uppercase tracking-[0.22em] text-primary-300 font-medium">
              {isEdit ? "Edit port" : "New port"}
            </span>
            <span className="text-xl font-semibold tracking-tight font-mono leading-tight">
              {isEdit ? portName(port!, applianceKind) : "Add a port"}
            </span>
          </ModalHeader>

          <ModalBody className="py-5">
            <form
              id="port-form"
              onSubmit={handleSubmit((values) => mutation.mutate(values))}
              className="space-y-5"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="port-number" className={fieldLabel}>
                    Port number
                  </label>
                  <Controller
                    control={control}
                    name="number"
                    render={({ field }) => (
                      <TextInput
                        {...field}
                        id="port-number"
                        isDisabled={isIntrinsic}
                        aria-label="Port number"
                        type="number"
                        // 0 is a legal port number on a switch or router
                        // (#135). `min` is native constraint validation:
                        // with min=1 the browser refused to submit and no
                        // request was ever sent — silently (#136).
                        min={0}
                        isRequired
                        isInvalid={!!errors.number}
                        errorMessage={errors.number?.message}
                      />
                    )}
                  />
                </div>
                <div>
                  <label htmlFor="port-label" className={fieldLabel}>
                    Name{" "}
                    <span className="text-default-500 normal-case tracking-normal">
                      (optional)
                    </span>
                  </label>
                  <Controller
                    control={control}
                    name="label"
                    render={({ field }) => (
                      <TextInput
                        {...field}
                        id="port-label"
                        aria-label="Name"
                        isInvalid={!!errors.label}
                        errorMessage={errors.label?.message}
                      />
                    )}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className={fieldLabel}>Speed</label>
                  <Controller
                    control={control}
                    name="speed"
                    render={({ field }) => (
                      <SelectInput
                        aria-label="Speed"
                        value={field.value || null}
                        onChange={(k) => field.onChange(k == null ? "" : String(k))}
                        isClearable
                        placeholder="—"
                      >
                        {PORT_SPEEDS.map((s) => (
                          <SelectItem key={s} id={s} textValue={s} />
                        ))}
                      </SelectInput>
                    )}
                  />
                </div>
                <div>
                  <label className={fieldLabel}>Media</label>
                  <Controller
                    control={control}
                    name="media"
                    render={({ field }) => (
                      <SelectInput
                        aria-label="Media"
                        value={field.value || null}
                        onChange={(k) => field.onChange(k == null ? "" : String(k))}
                        isClearable
                        placeholder="—"
                      >
                        {PORT_MEDIA.map((m) => (
                          <SelectItem key={m} id={m} textValue={m} />
                        ))}
                      </SelectInput>
                    )}
                  />
                </div>
                <div>
                  <label className={fieldLabel}>Role</label>
                  <Controller
                    control={control}
                    name="role"
                    render={({ field }) => (
                      <SelectInput
                        isDisabled={isIntrinsic}
                        aria-label="Role"
                        value={field.value}
                        onChange={(k) => {
                          if (k != null) field.onChange(String(k));
                        }}
                      >
                        {roleOptions.map((r) => (
                          <SelectItem key={r} id={r} textValue={ROLE_LABEL[r]} />
                        ))}
                      </SelectInput>
                    )}
                  />
                </div>
              </div>

              <Controller
                control={control}
                name="poe"
                render={({ field }) => (
                  <div className="flex items-center justify-between gap-4 p-4 rounded-2xl bg-foreground/[0.03] border border-foreground/[0.06]">
                    <div className="leading-tight">
                      <p className="text-sm font-medium">PoE</p>
                      <p className="text-xs text-default-500 mt-0.5">
                        Port supplies Power over Ethernet.
                      </p>
                    </div>
                    <ToggleSwitch
                      size="md"
                      isSelected={field.value}
                      onValueChange={field.onChange}
                      aria-label="PoE"
                    />
                  </div>
                )}
              />

              {mutation.isError && (
                <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger">
                  {formatApiError(mutation.error)}
                </div>
              )}
            </form>
          </ModalBody>

          <ModalFooter className="pt-4">
            <Button variant="ghost" className="!rounded-2xl" onPress={close}>
              Cancel
            </Button>
            <ReadOnlyTooltip show={!canWrite}>
              <Button
                type="submit"
                form="port-form"
                variant="primary"
                className="!rounded-2xl shadow-glow-sm font-medium"
                isLoading={isSubmitting || mutation.isPending}
                isDisabled={!canWrite}
              >
                {isEdit ? "Save changes" : "Add port"}
              </Button>
            </ReadOnlyTooltip>
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
