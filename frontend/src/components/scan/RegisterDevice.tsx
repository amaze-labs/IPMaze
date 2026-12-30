import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { applianceOverviewKey, getApplianceOverview } from "@/api/endpoints/appliances";
import { listClusters } from "@/api/endpoints/clusters";
import { listLabels } from "@/api/endpoints/labels";
import { listNetworks } from "@/api/endpoints/networks";
import { listSites } from "@/api/endpoints/sites";
import { listWifis } from "@/api/endpoints/wifis";
import type { NetworkAppliance, Scan, ScanFinding } from "@/api/schemas";
import { ApplianceFormModal } from "@/components/appliances/ApplianceFormModal";
import { HostFormModal } from "@/components/hosts/HostFormModal";
import { InterfaceFormModal } from "@/components/interfaces/InterfaceFormModal";
import { prefillOf } from "@/lib/scanFinds";

import { PickRecordDialog } from "./PickRecordDialog";

/** A find on its way to its record. */
export interface Registering {
  find: ScanFinding;
  scan: Scan;
  /** The list's, for the focus to go on from the row that leaves it. */
  onSaved: () => void;
}

/** Which form is open: a new appliance has none in `appliance`. */
type Step = { form: "host" } | { form: "interface"; hostId: string } | { form: "appliance"; appliance: NetworkAppliance | null };

/** From a find to its record (#595): the host form first, the usual case, and
 *  from its line an appliance's or that of a device already recorded. Mounted
 *  while one is open. */
export function RegisterDevice({ find, scan, onSaved, onClose }: Registering & { onClose: () => void }) {
  // As it was when asked: a scan read again must not reset the form.
  const [found, setFound] = useState(() => prefillOf(find, scan));
  const [step, setStep] = useState<Step>({ form: "host" });
  const [picking, setPicking] = useState(false);

  const labelsQ = useQuery({ queryKey: ["labels"], queryFn: listLabels });
  const clustersQ = useQuery({ queryKey: ["clusters"], queryFn: listClusters });
  const sitesQ = useQuery({ queryKey: ["sites"], queryFn: listSites });
  const networksQ = useQuery({ queryKey: ["networks"], queryFn: listNetworks });
  const wifisQ = useQuery({ queryKey: ["wifis"], queryFn: listWifis });
  // The far end of its cables, which only the read model has.
  const existing = step.form === "appliance" ? step.appliance : null;
  const wiringQ = useQuery({
    queryKey: applianceOverviewKey(existing?.id ?? ""),
    queryFn: () => getApplianceOverview(existing!.id),
    enabled: !!existing,
  });

  const common = { isOpen: true, onClose, onSaved, found };
  if (step.form === "interface") {
    return <InterfaceFormModal {...common} hostId={step.hostId} networks={networksQ.data ?? []} siteId={found.site_id} />;
  }
  if (step.form === "appliance") {
    // It takes the site from the list as it opens.
    if (!sitesQ.data) return null;
    return (
      <ApplianceFormModal
        {...common}
        appliance={existing}
        sites={sitesQ.data}
        networks={networksQ.data ?? []}
        wifis={wifisQ.data ?? []}
        cabledPorts={wiringQ.data?.ports.some((p) => p.peer)}
        defaultSiteId={found.site_id}
      />
    );
  }
  return (
    <>
      <HostFormModal
        {...common}
        labels={labelsQ.data ?? []}
        clusters={clustersQ.data ?? []}
        preferredSiteId={found.site_id}
        onAppliance={(hostname) => {
          setFound({ ...found, hostname: hostname.trim() });
          setStep({ form: "appliance", appliance: null });
        }}
        onExisting={() => setPicking(true)}
      />
      {picking && (
        <PickRecordDialog
          found={found}
          onPick={(r) => setStep(r.kind === "host" ? { form: "interface", hostId: r.id } : { form: "appliance", appliance: r.appliance })}
          onClose={() => setPicking(false)}
        />
      )}
    </>
  );
}
