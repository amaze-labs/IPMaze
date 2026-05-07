import { z } from "zod";
import { apiFetch } from "@/api/client";
import { Label, LabelCreate, LabelSchema, LabelUpdate } from "@/api/schemas";

export async function listLabels(): Promise<Label[]> {
  const data = await apiFetch<unknown>("/api/labels");
  return z.array(LabelSchema).parse(data);
}

export async function getLabel(id: string): Promise<Label> {
  const data = await apiFetch<unknown>(`/api/labels/${id}`);
  return LabelSchema.parse(data);
}

export async function createLabel(input: LabelCreate): Promise<Label> {
  const data = await apiFetch<unknown>("/api/labels", {
    method: "POST",
    json: input,
  });
  return LabelSchema.parse(data);
}

export async function updateLabel(id: string, input: LabelUpdate): Promise<Label> {
  const data = await apiFetch<unknown>(`/api/labels/${id}`, {
    method: "PUT",
    json: input,
  });
  return LabelSchema.parse(data);
}

export async function deleteLabel(id: string): Promise<void> {
  await apiFetch(`/api/labels/${id}`, { method: "DELETE" });
}
