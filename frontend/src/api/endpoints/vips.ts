import { z } from "zod";
import { apiFetch } from "@/api/client";
import { Vip, VipCreate, VipSchema, VipUpdate } from "@/api/schemas";

export async function listVips(): Promise<Vip[]> {
  const data = await apiFetch<unknown>("/api/vips");
  return z.array(VipSchema).parse(data);
}

export async function getVip(id: string): Promise<Vip> {
  const data = await apiFetch<unknown>(`/api/vips/${id}`);
  return VipSchema.parse(data);
}

export async function createVip(input: VipCreate): Promise<Vip> {
  const data = await apiFetch<unknown>("/api/vips", {
    method: "POST",
    json: input,
  });
  return VipSchema.parse(data);
}

export async function updateVip(
  id: string,
  input: VipUpdate
): Promise<Vip> {
  const data = await apiFetch<unknown>(`/api/vips/${id}`, {
    method: "PUT",
    json: input,
  });
  return VipSchema.parse(data);
}

export async function deleteVip(id: string): Promise<void> {
  await apiFetch(`/api/vips/${id}`, { method: "DELETE" });
}
