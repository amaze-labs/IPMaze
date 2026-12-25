import { z } from "zod";
import { apiFetch } from "@/api/client";
import { PageSchema, type Page, type PageWrite } from "@/api/schemas";

export const PAGES_KEY = ["pages"] as const;

/** Every page with its text, by title. */
export async function listPages(): Promise<Page[]> {
  return z.array(PageSchema).parse(await apiFetch<unknown>("/api/pages"));
}

export async function getPage(id: string): Promise<Page> {
  return PageSchema.parse(await apiFetch<unknown>(`/api/pages/${id}`));
}

export async function createPage(input: PageWrite): Promise<Page> {
  return PageSchema.parse(await apiFetch<unknown>("/api/pages", { method: "POST", json: input }));
}

/** `revision` is the one the change was made on; another in place is a 409 `page_changed`. */
export async function updatePage(id: string, input: PageWrite & { revision: number }): Promise<Page> {
  return PageSchema.parse(await apiFetch<unknown>(`/api/pages/${id}`, { method: "PUT", json: input }));
}

export async function deletePage(id: string): Promise<void> {
  await apiFetch(`/api/pages/${id}`, { method: "DELETE" });
}
