# TOTP secrets encrypted at rest, and passkeys — design

Status: approved, 2026-12-24. Code read at `origin/main` 21081149. Implemented by
`../plans/2026-12-24-mfa-secret-encryption.md` (#657) and `../plans/2026-12-24-passkeys.md` (#663), in that order, in one pull request, #659.

## Goals

1. A copy of the database alone no longer gives the TOTP secrets.
2. The key that protects them can be replaced without anybody enrolling again.
3. A local user can sign in with a passkey only: no username, no password, no code. Password and TOTP stay.

Out of scope: accounts with no password at all, passkeys in OIDC mode (the identity provider's job),
attestation, passkey autofill in the username field, HSM / KMS, post-quantum session signing.

## Decisions

### TOTP secrets
- `MFA_ENCRYPTION_KEYS`: comma-separated base64 keys of exactly 32 bytes. The first encrypts, every one decrypts.
  Empty = cleartext as today, with a warning at startup when an enrolled account exists.
- AES-256-GCM, 12-byte random nonce per encryption, AAD = purpose + user id: a value copied to another row doesn't open.
- Stored as `v1:<key id>:<base64url(nonce + ciphertext + tag)>`, 92 characters. Key id = first 8 hex of the
  SHA-256 of the key, so nobody has to name keys. A base32 secret has no `:`, so the two forms can't be confused.
- At startup, after the migrations, cleartext and old-key rows are rewritten under the first key, one conditional
  UPDATE per row (safe with several replicas).
- A row that no configured key opens stops the startup, with a message naming the variable and the missing key id.
  The alternative, starting anyway, would show up only as "my code is wrong" for every enrolled user.
- Not derived from `SECRET_KEY`: rotating that one must keep costing a sign-in, not an enrolment.

### Passkeys
- Discoverable credentials, user verification REQUIRED and checked on the server: the passkey is both factors.
- RP ID and origin come from `PUBLIC_BASE_URL`, never from a request header. Passkeys are available only in local
  mode, with that variable set to an https URL on a domain name (or http on `localhost`). Not on an IP address: browsers refuse it.
- No attestation. User handle = the 16 bytes of `user.id` (random, no personal data).
- The challenge is 32 random bytes in a signed, HttpOnly, purpose-bound cookie valid 5 minutes; its id is written down
  when it is answered, right or wrong, so it works once. Asking for a challenge writes nothing to the database.
- **Algorithms**, offered in this order: ML-DSA-65, ML-DSA-87, ML-DSA-44, ES384, RS256 (2048 bits or more), ES256.
  Not EdDSA. The algorithm is stored per passkey. `PASSKEY_DISABLED_ALGORITHMS` (for example `ES256`) stops
  both offering and accepting one, at once, without waiting for a release.
- **ES256 is a dated exception.** It uses P-256. Apple Passwords, Google Password Manager, Samsung Pass and Bitwarden
  create nothing else today, so without it most people could not register. Review by 2027-06-30 (stop offering), and
  2027-12-31 (stop accepting). `docs/configuration.md` says so.
- A signature counter that doesn't grow is recorded in the audit log, not refused: synced passkeys often send 0.
- **Adding or removing a factor asks for the strongest proof the account has.** With a passkey or TOTP on: a passkey, or
  the password plus a TOTP / recovery code. With neither: the password. This also covers turning TOTP on for an account
  that already has a passkey: otherwise a stolen password would be enough to add a second factor and enter a
  workspace that requires one.
- **Recovery codes belong to the account**, not to TOTP: the first of the two factors issues them, removing the last one
  deletes them. Password + recovery code is how somebody who lost the only passkey replaces it.
  A recovery code never makes new recovery codes: that takes a passkey or a TOTP code.
- **Workspace policy (#414)** is met by TOTP on the account, or by THIS session having been opened with a passkey. A
  password-only session doesn't meet it, even if the account has a passkey. Personal API tokens: as today, only with TOTP on.
- Adding a passkey re-issues the caller's session as a passkey session, and drops a TOTP enrolment started but not confirmed. Removing one ends every other session.
- Adding and removing send an email when SMTP is configured, and always write an audit row.
- A password reset keeps the passkeys (it must not get around a second factor); its email says how many of them can sign in.

## Standards checked (2026-12-24, primary text)

| Requirement | Source | Here |
|---|---|---|
| TOTP seeds encrypted, seed never returned after enrolment | [OWASP MFA](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html) | plan 1 |
| Access to the TOTP keys limited to the components that need them | [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html) | plan 1; the text I read doesn't literally ask for encryption |
| Authenticated encryption, nonces never reused, keys replaceable, secrets managed | [ASVS 5.0](https://github.com/OWASP/ASVS/tree/v5.0.0/5.0/en) 11.2.2, 11.3.2–11.3.4, 13.3.1, 13.3.4 | plan 1 |
| Binding a factor needs the account's strongest authentication, and a notice through another channel | NIST SP 800-63B-4; ASVS 6.3.7, 7.5.1 | plan 2; without SMTP there is no other channel, documented |
| UV required, exact origins, RP ID not from a header, one-use challenge bound to its ceremony | [OWASP passkeys](https://cheatsheetseries.owasp.org/cheatsheets/Passkey_Security_Cheat_Sheet.html), [WebAuthn L3](https://www.w3.org/TR/webauthn-3/) | plan 2 |
| Synced passkeys fine at AAL2, never AAL3 | NIST SP 800-63B-4 | IPMaze claims no AAL3 |
| P-256 and EdDSA on the way out, ML-DSA first | OWASP passkeys; [NSA PP-26-4956](https://www.aha.org/system/files/media/file/2026/12/national-security-agency-cybersecurity-advisory-immediate-actions-to-push-toward-post-quantum-december-2026.pdf) lists as not approved the curves other than P-384 / P-521, and EdDSA; [NIST, 2026-12-03](https://www.nist.gov/pqc/nist-statement-implications-recent-research-cryptographic-security) asks to speed the transition up, naming no algorithm | the order, the per-passkey algorithm, the switch |
| What authenticators can create | [passkeys.dev](https://passkeys.dev/docs/reference/credential-managers/alg-support/), updated 2026-12-08 | why ES256 stays for now |
| TOTP lifetime of 30 seconds at most | ASVS 6.5.5 (level 2) | NOT met, and not changed: `TOTP_VALID_WINDOW = 1` also accepts the step before and after. NIST asks for an allowance for clock drift and typing time; each code still works once |

RS256 before ES256 is our choice, not a standard's: OWASP only says 2048 bits or more if it is accepted.
