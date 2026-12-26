import i18n from "@/i18n";

/**
 * Passkeys in the browser (#663), with its own JSON helpers: the API's options
 * go in and the answer comes out as JSON, neither read nor logged here.
 */

/** The person closed the prompt, let it run out, or has no passkey here: the
 *  browser doesn't say which. */
export class PasskeyCancelled extends Error {}

/** The browser can't do it here, for a reason worth telling: `message` is that
 *  reason, in the user's language. */
export class PasskeyRefused extends Error {}

/** False on an insecure page too: there is no `PublicKeyCredential` there. */
export function passkeysSupported(): boolean {
  return (
    typeof PublicKeyCredential !== "undefined" &&
    "parseCreationOptionsFromJSON" in PublicKeyCredential &&
    "parseRequestOptionsFromJSON" in PublicKeyCredential &&
    "toJSON" in PublicKeyCredential.prototype
  );
}

async function ask(prompt: () => Promise<Credential | null>, signal?: AbortSignal): Promise<unknown> {
  let credential: Credential | null;
  try {
    credential = await prompt();
  } catch (err) {
    const name = err instanceof DOMException ? err.name : "";
    if (name === "NotAllowedError" || name === "AbortError") throw new PasskeyCancelled();
    // This device already has a passkey of the account.
    if (name === "InvalidStateError") throw new PasskeyRefused(i18n.t("errors:passkey_already_registered"));
    // The page isn't at the address the passkeys are for.
    if (name === "SecurityError") throw new PasskeyRefused(i18n.t("errors:passkey_unavailable"));
    throw err;
  }
  // `signal` may come after the answer, too late for the browser.
  if (!credential || signal?.aborted) throw new PasskeyCancelled();
  return (credential as PublicKeyCredential).toJSON();
}

/** Make a passkey: the answer to an API's creation options. Abort `signal` when
 *  the person leaves: it closes the prompt. */
export async function createPasskey(options: unknown, signal?: AbortSignal): Promise<unknown> {
  const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(
    options as PublicKeyCredentialCreationOptionsJSON,
  );
  return ask(() => navigator.credentials.create({ publicKey, signal }), signal);
}

/** Use a passkey: the answer to an API's request options. `signal` as above. */
export async function getPasskey(options: unknown, signal?: AbortSignal): Promise<unknown> {
  const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(
    options as PublicKeyCredentialRequestOptionsJSON,
  );
  return ask(() => navigator.credentials.get({ publicKey, signal }), signal);
}
