import { useQuery } from "@tanstack/react-query";

import { listNetworks } from "@/api/endpoints/networks";
import { listSites } from "@/api/endpoints/sites";
import type { Scan } from "@/api/schemas";

/** What the network of a scan is, beside its subnet: `Servers · Home lab`.
 *  The site always: another one may have the same subnet (#724). */
export function ScannedNetwork({ scan }: { scan: Scan }) {
  const networksQ = useQuery({ queryKey: ["networks"], queryFn: listNetworks });
  const sitesQ = useQuery({ queryKey: ["sites"], queryFn: listSites });
  const network = networksQ.data?.find((n) => n.id === scan.network_id);
  const site = sitesQ.data?.find((s) => s.id === scan.site_id);
  return [network?.description, site?.name].filter(Boolean).join(" · ");
}
