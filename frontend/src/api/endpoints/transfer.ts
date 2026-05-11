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
}

export async function exportAll(): Promise<ExportDocument> {
  return apiFetch<ExportDocument>("/api/export");
}

export async function importAll(
  document: unknown,
  replace = true
): Promise<ImportSummary> {
  return apiFetch<ImportSummary>("/api/import", {
    method: "POST",
    json: document,
    query: { replace },
  });
}
