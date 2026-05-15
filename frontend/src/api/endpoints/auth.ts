import { z } from "zod";
import { apiFetch } from "@/api/client";

// Mirror of `GET /api/auth/config` on the backend. The OIDC sub-object is
// only present when mode === "oidc"; we keep it optional in both shapes so
// callers can `if (config.mode === "oidc")` and narrow safely.
const AuthConfigSchema = z.object({
  mode: z.enum(["local", "oidc"]),
  oidc: z
    .object({
      button_label: z.string(),
    })
    .optional(),
});

export type AuthConfig = z.infer<typeof AuthConfigSchema>;

export async function getAuthConfig(): Promise<AuthConfig> {
  const data = await apiFetch<unknown>("/api/auth/config");
  return AuthConfigSchema.parse(data);
}
