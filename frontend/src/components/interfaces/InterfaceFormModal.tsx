import { useEffect } from "react";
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
  Switch,
} from "@heroui/react";
import { useForm, Controller } from "react-hook-form";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { Interface, InterfaceCreate, Network } from "@/api/schemas";
import {
  createInterface,
  updateInterface,
} from "@/api/endpoints/interfaces";
import { ApiError } from "@/api/client";

interface InterfaceFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  hostId: string;
  iface?: Interface | null;
  networks: Network[];
}

interface FormValues {
  name: string;
  ip: string;
  mac: string;
  network_id: string;
  tagged: boolean;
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
  name: "",
  ip: "",
  mac: "",
  network_id: "",
  tagged: false,
});

const fromInterface = (i: Interface): FormValues => ({
  name: i.name,
  ip: i.ip,
  mac: i.mac ?? "",
  network_id: i.network_id,
  tagged: !!i.tagged,
});

function buildPayload(values: FormValues, hostId: string): InterfaceCreate {
  return {
    name: values.name.trim(),
    ip: values.ip.trim(),
    mac: values.mac.trim() || null,
    network_id: values.network_id,
    host_id: hostId,
    tagged: values.tagged,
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
  if (err instanceof ApiError && err.status === 409) {
    return "An interface with this IP already exists in this network.";
  }
  if (err instanceof Error) return err.message;
  return "Unknown error";
}

export function InterfaceFormModal({
  isOpen,
  onClose,
  hostId,
  iface,
  networks,
}: InterfaceFormModalProps) {
  const queryClient = useQueryClient();
  const isEdit = !!iface;

  const {
    control,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({ defaultValues: emptyForm() });

  useEffect(() => {
    if (isOpen) {
      reset(iface ? fromInterface(iface) : emptyForm());
    }
  }, [isOpen, iface, reset]);

  const mutation = useMutation({
    mutationFn: async (values: FormValues) => {
      const payload = buildPayload(values, hostId);
      return isEdit
        ? updateInterface(iface!.id, payload)
        : createInterface(payload);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["interfaces"] });
      onClose();
    },
  });

  const sortedNetworks = [...networks].sort((a, b) =>
    a.subnet.localeCompare(b.subnet, undefined, { sensitivity: "base" })
  );

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      backdrop="blur"
      size="md"
      placement="center"
      scrollBehavior="inside"
      classNames={{
        base: "sm:!rounded-3xl !rounded-none !m-0 sm:my-0 h-dvh sm:h-auto !max-h-dvh sm:!max-h-[calc(100dvh-2rem)] bg-content1/95 border border-foreground/[0.08]",
        wrapper: "items-stretch sm:items-center !p-0 sm:p-4",
        backdrop: "bg-background/70 backdrop-blur-md",
        header: "border-b border-foreground/[0.06]",
        footer: "border-t border-foreground/[0.06]",
        closeButton: "hover:bg-foreground/[0.06]",
      }}
    >
      <ModalContent>
        {(close) => (
          <>
            <ModalHeader className="flex flex-col gap-0.5 pb-4">
              <span className="text-[10px] uppercase tracking-[0.22em] text-primary-300 font-medium">
                {isEdit ? "Edit interface" : "New interface"}
              </span>
              <span className="text-xl font-semibold tracking-tight font-mono leading-tight">
                {isEdit ? iface!.name : "Add a new interface"}
              </span>
            </ModalHeader>

            <ModalBody className="py-5">
              <form
                id="interface-form"
                onSubmit={handleSubmit((values) => mutation.mutate(values))}
                className="space-y-5"
              >
                {/* Name */}
                <div>
                  <label htmlFor="iface-name" className={fieldLabel}>
                    Name
                  </label>
                  <Controller
                    control={control}
                    name="name"
                    rules={{
                      required: "Name is required",
                      maxLength: { value: 120, message: "Max 120 characters" },
                    }}
                    render={({ field }) => (
                      <Input
                        {...field}
                        id="iface-name"
                        aria-label="Name"
                        variant="bordered"
                        radius="md"
                        isInvalid={!!errors.name}
                        errorMessage={errors.name?.message}
                        classNames={inputClassNames}
                        autoCapitalize="off"
                        autoCorrect="off"
                        spellCheck={false}
                      />
                    )}
                  />
                </div>

                {/* Network */}
                <div>
                  <label htmlFor="iface-network" className={fieldLabel}>
                    Network
                  </label>
                  <Controller
                    control={control}
                    name="network_id"
                    rules={{ required: "Network is required" }}
                    render={({ field }) => (
                      <Select
                        id="iface-network"
                        aria-label="Network"
                        placeholder={
                          networks.length === 0
                            ? "No networks yet — create one first"
                            : "Select a network"
                        }
                        selectedKeys={field.value ? [field.value] : []}
                        onSelectionChange={(keys) => {
                          const k = Array.from(keys)[0];
                          field.onChange(k ? String(k) : "");
                        }}
                        variant="bordered"
                        radius="md"
                        isDisabled={networks.length === 0}
                        isInvalid={!!errors.network_id}
                        errorMessage={errors.network_id?.message}
                        classNames={selectClassNames}
                      >
                        {sortedNetworks.map((n) => (
                          <SelectItem
                            key={n.id}
                            textValue={n.subnet}
                            description={n.description ?? undefined}
                          >
                            <span className="font-mono">{n.subnet}</span>
                          </SelectItem>
                        ))}
                      </Select>
                    )}
                  />
                </div>

                {/* IP + MAC */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="iface-ip" className={fieldLabel}>
                      IP address
                    </label>
                    <Controller
                      control={control}
                      name="ip"
                      rules={{
                        required: "IP is required",
                        pattern: {
                          value: /^\d{1,3}(?:\.\d{1,3}){3}$/,
                          message: "Must be a valid IPv4",
                        },
                      }}
                      render={({ field }) => (
                        <Input
                          {...field}
                          id="iface-ip"
                          aria-label="IP address"
                          variant="bordered"
                          radius="md"
                          isInvalid={!!errors.ip}
                          errorMessage={errors.ip?.message}
                          classNames={inputClassNames}
                          autoCapitalize="off"
                          autoCorrect="off"
                          spellCheck={false}
                        />
                      )}
                    />
                  </div>
                  <div>
                    <label htmlFor="iface-mac" className={fieldLabel}>
                      MAC{" "}
                      <span className="text-default-500 normal-case tracking-normal">
                        (optional)
                      </span>
                    </label>
                    <Controller
                      control={control}
                      name="mac"
                      render={({ field }) => (
                        <Input
                          {...field}
                          id="iface-mac"
                          aria-label="MAC address"
                          variant="bordered"
                          radius="md"
                          isInvalid={!!errors.mac}
                          errorMessage={errors.mac?.message}
                          classNames={inputClassNames}
                          autoCapitalize="off"
                          autoCorrect="off"
                          spellCheck={false}
                        />
                      )}
                    />
                  </div>
                </div>

                {/* Tagged switch */}
                <div>
                  <Controller
                    control={control}
                    name="tagged"
                    render={({ field }) => (
                      <div className="flex items-center justify-between gap-4 p-4 rounded-2xl bg-foreground/[0.03] border border-foreground/[0.06]">
                        <div className="leading-tight">
                          <p className="text-sm font-medium">Tagged</p>
                          <p className="text-xs text-default-500 mt-0.5">
                            Traffic arrives with a VLAN tag (802.1Q). Leave off for untagged / access traffic.
                          </p>
                        </div>
                        <Switch
                          size="md"
                          color="primary"
                          isSelected={!!field.value}
                          onValueChange={field.onChange}
                          aria-label="Tagged"
                        />
                      </div>
                    )}
                  />
                </div>

                {mutation.isError && (
                  <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger">
                    {formatApiError(mutation.error)}
                  </div>
                )}
              </form>
            </ModalBody>

            <ModalFooter className="pt-4">
              <Button variant="light" className="!rounded-2xl" onPress={close}>
                Cancel
              </Button>
              <Button
                type="submit"
                form="interface-form"
                color="primary"
                className="!rounded-2xl shadow-glow-sm font-medium"
                isLoading={isSubmitting || mutation.isPending}
              >
                {isEdit ? "Save changes" : "Create interface"}
              </Button>
            </ModalFooter>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}
