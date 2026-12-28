import { apiFetch } from "@/api/client";
import {
  TokenLimitArea,
  TokenLimitCatalogue,
  TokenLimitCatalogueSchema,
  TokenLimitPreviewSchema,
  TokenLimits,
} from "@/api/schemas";

// What a read token can be limited to (#688).
export async function getTokenLimits(): Promise<TokenLimitCatalogue> {
  return TokenLimitCatalogueSchema.parse(await apiFetch<unknown>("/api/token-limits"));
}

/** One of the caller's own records as a token with these limits would get it:
 *  the server's answer, so the rules are never written twice. Null when there
 *  is no record, or the token doesn't read that kind. */
export async function previewTokenLimits(
  limits: TokenLimits | null,
  area: TokenLimitArea,
  /** A workspace token's own workspace; absent = the active scope. */
  tenant?: string,
): Promise<Record<string, unknown> | null> {
  const data = await apiFetch<unknown>("/api/token-limits/preview", {
    method: "POST",
    json: { limits, area },
    ...(tenant && { tenant }),
  });
  return TokenLimitPreviewSchema.parse(data).record;
}
