/**
 * An invitation link (`/invite?token=…`) survives a sign-in (#304): the page
 * remembers its token in sessionStorage before sending a signed-out visitor
 * to the login page or the identity provider, and the app comes back to the
 * page once a session exists — the login page right after a password / MFA
 * sign-in, `ProtectedRoute` after the OIDC callback (which always lands on
 * `/`). sessionStorage: it survives the full-page round trip through the IdP
 * and ends with the tab. Every access is guarded, private modes can refuse it.
 */
const INVITE_RESUME_KEY = "ipmaze.invite.token";

/** The workspace a link sign-up just joined, entered by the tenant reconcile
 *  that the new session triggers (see `TenantContext.loadAndReconcile`). */
const JOINED_TENANT_KEY = "ipmaze.invite.joined_tenant";

function put(key: string, value: string) {
  try {
    sessionStorage.setItem(key, value);
  } catch {
    /* sessionStorage unavailable — the page simply won't be resumed */
  }
}

function take(key: string): string | null {
  try {
    const value = sessionStorage.getItem(key);
    if (value !== null) sessionStorage.removeItem(key);
    return value || null;
  } catch {
    return null;
  }
}

export function rememberInvite(token: string) {
  put(INVITE_RESUME_KEY, token);
}

/** The remembered token, cleared on read: a link is resumed once. */
export function takeInvite(): string | null {
  return take(INVITE_RESUME_KEY);
}

/** One is waiting to be resumed: read without spending it. */
export function hasRememberedInvite(): boolean {
  try {
    return !!sessionStorage.getItem(INVITE_RESUME_KEY);
  } catch {
    return false;
  }
}

/** Where to go after a sign-in: the remembered invitation, if any. */
export function inviteReturnPath(): string | null {
  const token = takeInvite();
  return token ? `/invite?token=${encodeURIComponent(token)}` : null;
}

export function rememberJoinedTenant(tenantId: string) {
  put(JOINED_TENANT_KEY, tenantId);
}

export function takeJoinedTenant(): string | null {
  return take(JOINED_TENANT_KEY);
}
