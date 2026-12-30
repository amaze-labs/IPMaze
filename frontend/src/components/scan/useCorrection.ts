import { useMutation, useQueryClient } from "@tanstack/react-query";

import { updateAppliance, updateAppliancePort } from "@/api/endpoints/appliances";
import { updateInterface } from "@/api/endpoints/interfaces";
import type { ScanFinding } from "@/api/schemas";

/** Only what changes: the rest of the record is as it is. */
type Correction = { mac: string } | { ip: string } | { addressing: "dhcp"; ip: null } | { addressing: "reserved"; ip: string };

function correct(fix: NonNullable<ScanFinding["fix"]>, change: Correction): Promise<unknown> {
  if (fix.kind === "interface") return updateInterface(fix.id, change);
  if ("mac" in change) {
    return fix.kind === "port"
      ? updateAppliancePort(fix.appliance_id!, fix.id, change)
      : updateAppliance(fix.id, { management_mac: change.mac });
  }
  return updateAppliance(fix.id, { management_ip: change.ip });
}

/** Corrects the one record that a find's `fix` names, which is the server's
 *  choice (#595). Pending until the finds are read again, without this one. */
export function useCorrection(find: ScanFinding, onSaved: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (change: Correction) => correct(find.fix!, change),
    onSuccess: onSaved,
    onSettled: () => {
      for (const key of ["interfaces", "hosts", "appliances", "appliance", "sites"]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
      return queryClient.invalidateQueries({ queryKey: ["networks"] });
    },
  });
}
