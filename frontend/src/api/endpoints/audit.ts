import { z } from "zod";
import { apiFetch } from "@/api/client";
import { AuditEvent, AuditEventSchema } from "@/api/schemas";

export interface AuditQuery {
  category?: string;
  action?: string;
  actor_user_id?: string;
  since?: string;
  until?: string;
  limit?: number;
  offset?: number;
}

export interface AuditPage {
  items: AuditEvent[];
  total: number;
}

const AuditPageSchema = z.object({
  items: z.array(AuditEventSchema),
  total: z.number().int(),
});

// GET /api/tenants/{id}/audit — admin-only, newest-first, paginated.
export async function listTenantAudit(
  tenantId: string,
  params: AuditQuery = {},
): Promise<AuditPage> {
  const data = await apiFetch<unknown>(`/api/tenants/${tenantId}/audit`, {
    query: {
      category: params.category,
      action: params.action,
      actor_user_id: params.actor_user_id,
      since: params.since,
      until: params.until,
      limit: params.limit,
      offset: params.offset,
    },
  });
  return AuditPageSchema.parse(data);
}

// GET /api/tenants/{id}/audit/actions — distinct actions for the dropdown.
export async function listAuditActions(tenantId: string): Promise<string[]> {
  const data = await apiFetch<unknown>(
    `/api/tenants/${tenantId}/audit/actions`,
  );
  return z.array(z.string()).parse(data);
}
