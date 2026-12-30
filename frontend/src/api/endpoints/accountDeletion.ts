import { z } from "zod";
import { apiFetch } from "@/api/client";

// Deleting your own account (#681), from a browser session only.

const StepSchema = z.enum(["password", "username", "code", "passkey", "email"]);
/** One confirmation: `code` is the authenticator's, or a recovery code. */
export type DeletionStep = z.infer<typeof StepSchema>;

const WorkspaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  // `deleted`: nobody else is an owner of it, or the other owners are going too.
  outcome: z.enum(["deleted", "kept"]),
  other_members: z.number(),
  // Those of them who are admins.
  other_admins: z.number(),
  // Its other owners are about to be deleted too: the last one's day.
  others_until: z.string().nullable(),
});
export type DeletionWorkspace = z.infer<typeof WorkspaceSchema>;

const DatesSchema = z.object({ suspended_from: z.string(), delete_after: z.string() });
/** Suspended from the first day, deleted on the second. */
export type DeletionDates = z.infer<typeof DatesSchema>;

const PreviewSchema = z.object({
  workspaces: z.array(WorkspaceSchema),
  steps: z.array(StepSchema),
  scheduled: DatesSchema.nullable(),
  // Null: with no wait, it is gone at once.
  if_now: DatesSchema.nullable(),
  // Only when the account may be used until a day that was asked for.
  if_until: DatesSchema.nullable(),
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

/** `workspaceIds`: the ones the person was told will be deleted. `activeUntil`:
 *  the account works until then. Null: it is gone, with no wait. */
export async function deleteAccount(
  workspaceIds: string[],
  activeUntil?: string,
): Promise<DeletionDates | null> {
  const answer = await apiFetch<unknown>("/api/users/me", {
    method: "DELETE",
    json: { workspace_ids: workspaceIds, active_until: activeUntil },
  });
  return DatesSchema.safeParse(answer).data ?? null;
}

export async function cancelAccountDeletion(): Promise<void> {
  await apiFetch("/api/users/me/deletion", { method: "DELETE" });
}

/** The day a workspace goes: with the last of its owners. Null: at once. */
export function deletedOn(workspace: DeletionWorkspace, dates: DeletionDates | null): string | null {
  const mine = dates?.delete_after ?? null;
  const others = workspace.others_until;
  if (mine === null || others === null) return mine ?? others;
  return Date.parse(others) > Date.parse(mine) ? others : mine;
}
