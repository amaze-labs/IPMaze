import { useEffect, useMemo, useState } from "react";
import { useForm, Controller, useWatch } from "react-hook-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Eye, EyeOff } from "lucide-react";
import { useTranslation } from "react-i18next";

import {
  Network,
  Wifi,
  WifiCreate,
  WIFI_BANDS,
  WIFI_SECURITY,
  isEnterpriseSecurity,
} from "@/api/schemas";
import { listNetworks } from "@/api/endpoints/networks";
import { listSites } from "@/api/endpoints/sites";
import { createWifi, updateWifi } from "@/api/endpoints/wifis";
import { useWifiVault, type OpenWifi } from "@/auth/WifiVaultContext";
import { encryptSecret } from "@/lib/wifiVault";
import { EntityMultiPicker } from "@/components/common/EntityMultiPicker";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { Button } from "@/components/ui/Button";
import {
  SelectInput,
  SelectItem,
  TextAreaInput,
  TextInput,
  fieldLabel,
  fieldLabelSuffix,
} from "@/components/ui/fields";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { isMeshNetwork, networkDetail, networkLabel, networkOrder, networkPlace, networkSearchText } from "@/lib/networks";
import { copyToClipboard, sameIds } from "@/lib/utils";

interface WifiFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** From `useOpenWifis` (#351): `sealed` = an encrypted password this tab
   *  can't open, kept as stored unless the scope is unlocked. */
  wifi?: OpenWifi | null;
  /** Fired with the freshly created Wi-Fi after a successful CREATE only. */
  onCreated?: (wifi: Wifi) => void;
  /** Opened from inside the network form, which links the new Wi-Fi with its
   *  own save (#576): no Networks field, and none are sent. */
  hideNetworks?: boolean;
}

interface FormValues {
  ssid: string;
  description: string;
  password: string;
  bands: string[];
  security: string; // "" means open
  network_ids: string[];
}

// The Security select's key for "no scheme": the form keeps "" (sent as
// null), the select needs a real key to show Open as a choice.
const OPEN = "open";

const emptyForm = (): FormValues => ({
  ssid: "",
  description: "",
  password: "",
  bands: [],
  security: "",
  network_ids: [],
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
  network_ids: w.network_ids,
});

function buildPayload(values: FormValues): WifiCreate {
  return {
    ssid: values.ssid.trim(),
    description: values.description.trim() || null,
    // An Enterprise network has no shared password (#518).
    password: values.password === "" || isEnterpriseSecurity(values.security) ? null : values.password,
    band: values.bands.length > 0 ? values.bands.join(", ") : null,
    security: values.security
      ? (values.security as (typeof WIFI_SECURITY)[number])
      : null,
    network_ids: values.network_ids,
  };
}

export function WifiFormModal({
  isOpen,
  onClose,
  wifi,
  onCreated,
  hideNetworks = false,
}: WifiFormModalProps) {
  const { t } = useTranslation(["wifis", "common"]);
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const isEdit = !!wifi;

  const networksQ = useQuery({ queryKey: ["networks"], queryFn: listNetworks, enabled: isOpen && !hideNetworks });
  const sitesQ = useQuery({ queryKey: ["sites"], queryFn: listSites, enabled: isOpen && !hideNetworks });
  // A mesh VPN's range has no Wi-Fi.
  const networks = useMemo(() => (networksQ.data ?? []).filter((n) => !isMeshNetwork(n)), [networksQ.data]);
  const siteNameById = useMemo(() => new Map((sitesQ.data ?? []).map((s) => [s.id, s.name])), [sitesQ.data]);
  // Encrypted scope (#351): the password is encrypted here, before it
  // leaves the browser; while locked it can't be set nor shown.
  const vault = useWifiVault();
  const encrypted = !!vault.state?.enabled || !!wifi?.sealed;
  const locked = encrypted && !vault.key;
  const sealed = !!wifi?.sealed;

  const {
    control,
    handleSubmit,
    reset,
    setValue,
    getValues,
    trigger,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({ defaultValues: emptyForm() });

  // Password and security go together (the API enforces the same rule on
  // the merged row): a password with a PSK scheme, an Enterprise scheme
  // with none (#518: every user brings their own credentials, so the
  // password field goes away), or Open with neither. Open is a real choice
  // in the select; each field checks the other on submit, and clearing the
  // password of a PSK network switches back to Open.
  const password = useWatch({ control, name: "password" });
  const security = useWatch({ control, name: "security" });
  const enterprise = isEnterpriseSecurity(security);
  // A sealed password is still there, just not shown.
  const hasPassword = !!password || sealed;
  useEffect(() => {
    if (!hasPassword && !isEnterpriseSecurity(getValues("security"))) {
      setValue("security", "", { shouldValidate: true });
    }
  }, [hasPassword, setValue, getValues]);

  // A row stored before the rule existed can hold a security type with no
  // password: it opens with its scheme and no password, which can't be
  // saved as is, so say why up front instead of on submit. An Enterprise
  // scheme says instead why there is no password.
  const securityHint = enterprise
    ? t("enterprise.formHint")
    : !hasPassword && !!security
      ? t("form.securityNeedsPassword", { security })
      : undefined;

  const [showPw, setShowPw] = useState(false);
  const [pwCopied, setPwCopied] = useState(false);

  useEffect(() => {
    if (isOpen) {
      reset(wifi ? fromWifi(wifi) : emptyForm());
      setShowPw(false);
      setPwCopied(false);
    }
  }, [isOpen, wifi, reset]);

  const mutation = useMutation({
    mutationFn: async (values: FormValues) => {
      const payload: Partial<WifiCreate> = buildPayload(values);
      // The set replaces the stored one: sent only when changed here, or saving
      // another field would undo a link made elsewhere meanwhile (#576).
      if (hideNetworks || (wifi && sameIds(values.network_ids, wifi.network_ids))) delete payload.network_ids;
      // Enterprise: null drops a stored password, sealed or not.
      if (sealed && !isEnterpriseSecurity(values.security)) delete payload.password; // kept as stored
      else if (encrypted && payload.password) {
        // The key is checked against the vault the server holds now: one
        // changed since the unlock would store a password nobody can read.
        const key = await vault.confirmKey();
        if (!key) throw new Error(t("vault.changedElsewhere"));
        payload.password = await encryptSecret(key, payload.password);
      }
      return isEdit ? updateWifi(wifi!.id, payload) : createWifi(payload as WifiCreate);
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["wifis"] });
      queryClient.invalidateQueries({ queryKey: ["networks"] });
      if (!isEdit) onCreated?.(data);
      onClose();
    },
  });

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="xl"
    >
      {(close) => (
        <>
          <ModalHeader
            title={isEdit ? t("form.editTitle") : t("form.newTitle")}
            context={
              isEdit ? (
                <span className="font-mono">{wifi!.ssid}</span>
              ) : (
                t("form.newContext")
              )
            }
          />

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
                    required: t("form.ssidRequired"),
                    validate: (v) =>
                      new TextEncoder().encode(v).length <= 32 ||
                      t("form.ssidTooLong"),
                  }}
                  render={({ field }) => (
                    <TextInput
                      {...field}
                      id="wifi-ssid"
                      aria-label="SSID"
                      isRequired
                      isInvalid={!!errors.ssid}
                      errorMessage={errors.ssid?.message}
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
                  {t("common:fields.description")}{" "}
                  <span className={fieldLabelSuffix}>
                    {t("form.optional")}
                  </span>
                </label>
                <Controller
                  control={control}
                  name="description"
                  render={({ field }) => (
                    <TextAreaInput
                      {...field}
                      id="wifi-description"
                      aria-label={t("common:fields.description")}
                      minRows={2}
                    />
                  )}
                />
              </div>

              {/* Password — none on an Enterprise network (#518). */}
              <div hidden={enterprise}>
                <label htmlFor="wifi-password" className={fieldLabel}>
                  {t("join.password")}{" "}
                  <span className={fieldLabelSuffix}>
                    {t("form.optional")}
                  </span>
                </label>
                <Controller
                  control={control}
                  name="password"
                  rules={{
                    validate: (v, values) =>
                      !!v ||
                      sealed ||
                      !values.security ||
                      isEnterpriseSecurity(values.security) ||
                      t("form.passwordRequired"),
                  }}
                  render={({ field }) => (
                    <TextInput
                      {...field}
                      onChange={(e) => {
                        field.onChange(e);
                        if (errors.security) void trigger("security");
                      }}
                      id="wifi-password"
                      isDisabled={locked}
                      placeholder={sealed ? "••••••••" : undefined}
                      description={locked ? t(sealed ? "vault.lockedKeep" : "vault.lockedSet") : undefined}
                      type={showPw ? "text" : "password"}
                      aria-label={t("join.password")}
                      autoComplete="off"
                      isInvalid={!!errors.password}
                      errorMessage={errors.password?.message}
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
                            aria-label={t("card.copyPassword")}
                            title={t("card.copyPassword")}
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
                              showPw ? t("form.hidePassword") : t("form.showPassword")
                            }
                          >
                            {showPw ? <EyeOff size={16} /> : <Eye size={16} />}
                          </button>
                        </div>
                      }
                    />
                  )}
                />
              </div>

              {/* Security + Bands */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="wifi-security" className={fieldLabel}>
                    {t("toolbar.security")}
                  </label>
                  <Controller
                    control={control}
                    name="security"
                    rules={{
                      validate: (v, values) =>
                        (!values.password && !sealed) ||
                        !!v ||
                        t("form.securityRequired"),
                    }}
                    render={({ field }) => (
                      <SelectInput
                        id="wifi-security"
                        aria-label={t("toolbar.security")}
                        value={field.value || OPEN}
                        onChange={(k) => {
                          field.onChange(k == null || k === OPEN ? "" : String(k));
                          if (errors.password) void trigger("password");
                        }}
                        isInvalid={!!errors.security}
                        errorMessage={errors.security?.message}
                        description={errors.security ? undefined : securityHint}
                      >
                        <SelectItem key={OPEN} id={OPEN} textValue={t("security.open")} />
                        {WIFI_SECURITY.map((s) => (
                          <SelectItem key={s} id={s} textValue={s} />
                        ))}
                      </SelectInput>
                    )}
                  />
                </div>
                <div>
                  <label htmlFor="wifi-bands" className={fieldLabel}>
                    {t("form.bands")}
                  </label>
                  <Controller
                    control={control}
                    name="bands"
                    render={({ field }) => (
                      <SelectInput
                        id="wifi-bands"
                        aria-label={t("form.bands")}
                        placeholder="2.4 / 5 / 6 GHz"
                        selectionMode="multiple"
                        value={field.value}
                        onChange={(keys) =>
                          field.onChange(keys.map((k) => String(k)))
                        }
                      >
                        {WIFI_BANDS.map((b) => (
                          <SelectItem key={b} id={b} textValue={b} />
                        ))}
                      </SelectInput>
                    )}
                  />
                </div>
              </div>

              {/* Networks (#576): the same link the network form edits. */}
              {!hideNetworks && (
                <div>
                  <label htmlFor="wifi-networks" className={fieldLabel}>
                    {t("common:entities.networks")}{" "}
                    <span className={fieldLabelSuffix}>
                      {t("form.networksOptional")}
                    </span>
                  </label>
                  <Controller
                    control={control}
                    name="network_ids"
                    render={({ field }) => (
                      <EntityMultiPicker<Network>
                        id="wifi-networks"
                        ariaLabel={t("common:entities.networks")}
                        items={networks}
                        selectedIds={field.value}
                        onChange={field.onChange}
                        getKey={(n) => n.id}
                        searchText={(n) => networkSearchText(n, networkPlace(n, siteNameById))}
                        sortBy={networkOrder()}
                        getTitle={(n) => <span className="font-mono">{n.subnet}</span>}
                        getDescription={(n) => networkDetail(n, networkPlace(n, siteNameById))}
                        renderChip={networkLabel}
                        placeholder={t("form.addNetwork")}
                        emptyPlaceholder={networksQ.isPending ? t("common:states.loading") : t("form.noNetworks")}
                      />
                    )}
                  />
                </div>
              )}

            </form>
          </ModalBody>

          <ModalFooter>
            <Button variant="outline" onPress={close}>
              {t("common:actions.cancel")}
            </Button>
            <ReadOnlyTooltip show={!canWrite}>
              <Button
                type="submit"
                form="wifi-form"
                variant="primary"
                isLoading={isSubmitting || mutation.isPending}
                isDisabled={!canWrite}
              >
                {isEdit ? t("form.saveChanges") : t("form.create")}
              </Button>
            </ReadOnlyTooltip>
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
