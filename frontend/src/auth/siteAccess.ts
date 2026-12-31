import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { getSiteAccess } from "@/api/endpoints/tenants";
import { useTenant } from "@/auth/TenantContext";

/** What an access kept to some sites (#742) can do in the workspace that is
 *  open. Nothing for anybody else: they never ask for the list. */
export function useSiteAccess() {
  const { tenants, activeTenantId, canWrite } = useTenant();
  const sites = tenants.find((w) => w.id === activeTenantId)?.sites ?? null;
  const limited = sites !== null;
  const { data } = useQuery({
    queryKey: ["site-access"],
    queryFn: getSiteAccess,
    enabled: limited,
    // A record is shared, or no longer, by an edit made anywhere.
    refetchOnMount: "always",
  });
  const readOnly = useMemo(() => (data ? new Set(data.read_only_ids) : null), [data]);
  return useMemo(
    () => ({
      sites,
      limited,
      /** The Wi-Fi passwords come with this access. */
      seesPasswords: !limited || !!sites?.wifi_passwords,
      /** What belongs to no site: a new site, label, mesh or page. And deleting
       *  a site: they only edit theirs. */
      canWriteAll: canWrite && !limited,
      /** This record: not one also used where they don't see. Not known yet
       *  (or none given): no. */
      canChange: (id: string | null | undefined) =>
        canWrite && (!limited || (!!id && !!readOnly && !readOnly.has(id))),
    }),
    [sites, limited, canWrite, readOnly],
  );
}

/** `canWrite`, for one record. */
export const useCanChange = (id: string | null | undefined) => useSiteAccess().canChange(id);
