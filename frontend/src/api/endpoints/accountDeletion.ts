import { z } from "zod";
import { apiFetch } from "@/api/client";

// Deleting your own account (#681), from a browser session only.

const StepSchema = z.enum(["password", "username", "code", "passkey", "email"]);
/** One confirmation: `code` is the authenticator's, or a recovery code. */
export type DeletionStep = z.infer<typeof StepSchema>;

const WorkspaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  // `deleted`: nobody else is an admin of it.
  outcome: z.enum(["deleted", "kept"]),
  other_members: z.number(),
});
export type DeletionWorkspace = z.infer<typeof WorkspaceSchema>;

const PreviewSchema = z.object({
  workspaces: z.array(WorkspaceSchema),
  steps: z.array(StepSchema),
});
export type AccountDeletionPreview = z.infer<typeof PreviewSchema>;

const ProgressSchema = z.object({
  next: StepSchema.nullable(),
  // Null: there was nothing to send.
  email_sent: z.boolean().nullable(),
});
export type DeletionProgress = z.infer<typeof ProgressSchema>;

/** Exactly one of them. A recovery code goes in `code`, for a passkey too. */
export type DeletionAnswer =
  | { password: string }
  | { username: string }
  | { code: string }
  | { passkey: unknown }
  | { email_code: string }
  | { send_email: true };

export async function getAccountDeletion(): Promise<AccountDeletionPreview> {
  return PreviewSchema.parse(await apiFetch<unknown>("/api/users/me/deletion"));
}

export async function proveAccountDeletion(step: DeletionAnswer): Promise<DeletionProgress> {
  return ProgressSchema.parse(
    await apiFetch<unknown>("/api/users/me/deletion/proof", { method: "POST", json: step }),
  );
}

/** `workspaceIds`: the ones the person was told will be deleted. */
export async function deleteAccount(workspaceIds: string[]): Promise<void> {
  await apiFetch("/api/users/me", { method: "DELETE", json: { workspace_ids: workspaceIds } });
}
