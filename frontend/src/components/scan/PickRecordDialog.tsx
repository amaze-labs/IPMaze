import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { listAppliances } from "@/api/endpoints/appliances";
import { listHostsOverview } from "@/api/endpoints/hosts";
import { listSites } from "@/api/endpoints/sites";
import type { NetworkAppliance } from "@/api/schemas";
import { useSiteAccess } from "@/auth/siteAccess";
import { KIND_LABEL } from "@/components/appliances/parts";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { Button } from "@/components/ui/Button";
import { fieldLabel } from "@/components/ui/fields";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { locale } from "@/i18n";
import { isCloudKind } from "@/lib/cloud";
import type { FoundDevice } from "@/lib/scanFinds";

/** The record a find is added to; the appliance as it is on Continue. */
export type PickedRecord = { kind: "host"; id: string } | { kind: "appliance"; appliance: NetworkAppliance };

interface Option {
  id: string;
  name: string;
  /** Two hosts may have the same name (#656): what tells them apart. */
  detail: string;
  record: PickedRecord;
}

const byName = (a: Option, b: Option) => a.name.localeCompare(b.name, locale(), { numeric: true, sensitivity: "base" });

/** "Add to one you already have", over the host form: hosts, then appliances. */
export function PickRecordDialog({
  found,
  onPick,
  onClose,
}: {
  found: FoundDevice;
  onPick: (record: PickedRecord) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation(["scan", "common"]);
  const hostsQ = useQuery({ queryKey: ["hosts", "overview"], queryFn: listHostsOverview });
  // Always read again: saving an appliance replaces its whole set of addresses,
  // and one recorded meanwhile would go with it.
  const appliancesQ = useQuery({ queryKey: ["appliances"], queryFn: listAppliances, refetchOnMount: "always" });
  const sitesQ = useQuery({ queryKey: ["sites"], queryFn: listSites });
  const { canChange } = useSiteAccess();
  const [pickedId, setPickedId] = useState<string | null>(null);

  const options = useMemo(() => {
    const siteName = new Map(sitesQ.data?.map((s) => [s.id, s.name]));
    const detail = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" · ");
    const hosts = (hostsQ.data ?? []).map((h): Option => ({
      id: h.id,
      name: h.hostname,
      detail: detail(t("pick.host"), siteName.get(h.site_id ?? ""), ...h.interfaces.map((i) => i.ip)),
      record: { kind: "host", id: h.id },
    }));
    // A host also at a site they don't see takes an interface at theirs; an
    // appliance is saved whole, so there it has to be all theirs (#742).
    // An unmanaged one has no address (#529), a cloud component no management
    // one (#717): there is nowhere to add this.
    const appliances = (appliancesQ.data ?? [])
      .filter((a) => a.managed && !isCloudKind(a.kind) && canChange(a.id))
      .map((a): Option => ({
        id: a.id,
        name: a.name,
        detail: detail(KIND_LABEL[a.kind], siteName.get(a.site_id), a.management_ip, ...a.addresses.map((x) => x.ip)),
        record: { kind: "appliance", appliance: a },
      }));
    return [...hosts.sort(byName), ...appliances.sort(byName)];
  }, [hostsQ.data, appliancesQ.data, sitesQ.data, canChange, t]);
  const loading = hostsQ.isLoading || appliancesQ.isLoading;
  const picked = options.find((o) => o.id === pickedId);
  const reading = picked?.record.kind === "appliance" && appliancesQ.isFetching;

  return (
    <Modal isOpen onOpenChange={(o) => !o && onClose()} size="sm" fit>
      {(close) => (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (picked && !reading) onPick(picked.record);
          }}
        >
          <ModalHeader icon={Link2} title={t("found.existing")} context={<span className="font-mono">{[found.seenAt, found.mac].filter(Boolean).join(" · ")}</span>} />
          <ModalBody className="py-5">
            <div>
              <label htmlFor="scan-pick-record" className={fieldLabel}>{t("pick.label")}</label>
              {/* No groups: with `getGroup`, typing breaks the page in the
                  development build (React's `logComponentRender`). */}
              <EntityAutocomplete<Option>
                id="scan-pick-record"
                ariaLabel={t("pick.label")}
                items={options}
                value={picked?.id}
                onChange={setPickedId}
                getKey={(o) => o.id}
                searchText={(o) => `${o.name} ${o.detail}`}
                getLabel={(o) => o.name}
                getTitle={(o) => <span className="font-mono">{o.name}</span>}
                getDescription={(o) => o.detail}
                inputClassName="font-mono"
                placeholder={t("pick.placeholder")}
                emptyPlaceholder={loading ? t("common:states.loading") : t("pick.none")}
              />
              <p className="mt-1.5 pl-1 text-xs text-default-500">{t("pick.hint")}</p>
            </div>
          </ModalBody>
          <ModalFooter>
            <Button variant="outline" onPress={close}>{t("common:actions.cancel")}</Button>
            <Button type="submit" isDisabled={!picked} isLoading={reading}>{t("pick.continue")}</Button>
          </ModalFooter>
        </form>
      )}
    </Modal>
  );
}
