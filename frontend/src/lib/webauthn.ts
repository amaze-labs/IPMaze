/**
 * Passkeys in the browser (#663), with its own JSON helpers: the API's options
 * go in and the answer comes out as JSON, neither read nor logged here.
 */

/** The person closed the prompt, let it run out, or has no passkey here: the
 *  browser doesn't say which. */
export class PasskeyCancelled extends Error {}

/** False on an insecure page too: there is no `PublicKeyCredential` there. */
export function passkeysSupported(): boolean {
  return (
    typeof PublicKeyCredential !== "undefined" &&
    "parseCreationOptionsFromJSON" in PublicKeyCredential &&
    "parseRequestOptionsFromJSON" in PublicKeyCredential &&
    "toJSON" in PublicKeyCredential.prototype
  );
}

async function ask(prompt: () => Promise<Credential | null>): Promise<unknown> {
  let credential: Credential | null;
  try {
    credential = await prompt();
  } catch (err) {
    if (err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "AbortError")) {
      throw new PasskeyCancelled();
    }
    throw err;
  }
  if (!credential) throw new PasskeyCancelled();
  return (credential as PublicKeyCredential).toJSON();
}

/** Make a passkey: the answer to an API's creation options. */
export async function createPasskey(options: unknown): Promise<unknown> {
  const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(
    options as PublicKeyCredentialCreationOptionsJSON,
  );
  return ask(() => navigator.credentials.create({ publicKey }));
}

/** Use a passkey: the answer to an API's request options. */
export async function getPasskey(options: unknown): Promise<unknown> {
  const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(
    options as PublicKeyCredentialRequestOptionsJSON,
  );
  return ask(() => navigator.credentials.get({ publicKey }));
}
