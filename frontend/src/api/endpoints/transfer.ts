import { apiFetch } from "@/api/client";

/**
 * The exported document is a free-form JSON. We don't parse it back into a
 * strict schema in the client — the only thing we do with it is download it
 * (for export) or POST it as-is (for import). The backend is the authority
 * on the format; on import it validates with Pydantic.
 */
export type ExportDocument = Record<string, unknown> & {
  $schema?: string;
  exported_at?: string;
  exported_by?: string;
};

export interface ImportSummary {
  status: "ok";
  replaced: boolean;
  imported: {
    sites: number;
    wifis: number;
    labels: number;
    clusters: number;
    networks: number;
    hosts: number;
    interfaces: number;
    vips: number;
  };
  // Non-fatal findings (e.g. an HA placement that had to be dropped because
  // its cluster no longer existed). Absent on older backends.
  warnings?: string[];
}

// `opts.tenant` targets a specific scope regardless of the active workspace:
// a string => that tenant, `null` => Personal. Omit to use the active scope.
export async function exportAll(opts?: {
  tenant?: string | null;
}): Promise<ExportDocument> {
  return apiFetch<ExportDocument>("/api/export", {
    ...(opts && "tenant" in opts ? { tenant: opts.tenant } : {}),
  });
}

export async function importAll(
  document: unknown,
  replace = true,
  opts?: { tenant?: string | null }
): Promise<ImportSummary> {
  return apiFetch<ImportSummary>("/api/import", {
    method: "POST",
    json: document,
    query: { replace },
    ...(opts && "tenant" in opts ? { tenant: opts.tenant } : {}),
  });
}
