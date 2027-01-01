import { apiFetch } from "@/api/client";
import { type Counts, CountsSchema } from "@/api/schemas";

export async function getCounts(): Promise<Counts> {
  return CountsSchema.parse(await apiFetch<unknown>("/api/counts"));
}
