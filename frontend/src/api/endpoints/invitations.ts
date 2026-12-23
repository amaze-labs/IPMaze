import { z } from "zod";
import { apiFetch } from "@/api/client";
import {
  InvitationLink,
  InvitationLinkSchema,
  MyInvitation,
  MyInvitationSchema,
} from "@/api/schemas";

export type InvitationOutcome = { message: string; tenant_id: string };

// GET /api/invitations — pending invitations addressed to the caller.
export async function listMyInvitations(): Promise<MyInvitation[]> {
  const data = await apiFetch<unknown>("/api/invitations");
  return z.array(MyInvitationSchema).parse(data);
}

// POST /api/invitations/{id}/accept — the caller joins the workspace.
export async function acceptInvitation(id: string): Promise<InvitationOutcome> {
  return apiFetch<InvitationOutcome>(`/api/invitations/${id}/accept`, {
    method: "POST",
  });
}

// POST /api/invitations/{id}/decline
export async function declineInvitation(
  id: string,
): Promise<InvitationOutcome> {
  return apiFetch<InvitationOutcome>(`/api/invitations/${id}/decline`, {
    method: "POST",
  });
}

// POST /api/invitations/link/lookup — public: what a link is for.
export async function lookupInvitationLink(
  token: string,
): Promise<InvitationLink> {
  const data = await apiFetch<unknown>("/api/invitations/link/lookup", {
    method: "POST",
    json: { token },
    skipAuthEvent: true,
  });
  return InvitationLinkSchema.parse(data);
}

// POST /api/invitations/link/accept — session; 403 when bound to another account.
export async function acceptInvitationLink(
  token: string,
): Promise<InvitationOutcome> {
  return apiFetch<InvitationOutcome>("/api/invitations/link/accept", {
    method: "POST",
    json: { token },
  });
}

// POST /api/invitations/link/decline — public.
export async function declineInvitationLink(token: string): Promise<void> {
  await apiFetch("/api/invitations/link/decline", {
    method: "POST",
    json: { token },
    skipAuthEvent: true,
  });
}

// POST /api/invitations/link/register — public: creates the account the link
// invites, joins the workspace and sets the session cookie.
export async function registerThroughInvitation(input: {
  token: string;
  username: string;
  password: string;
  full_name?: string;
  // Move the address from the account that has it (#612); without it, a 409.
  take_email?: boolean;
}): Promise<{ detail: string; username: string; tenant_id: string }> {
  return apiFetch("/api/invitations/link/register", {
    method: "POST",
    json: input,
    skipAuthEvent: true,
  });
}
