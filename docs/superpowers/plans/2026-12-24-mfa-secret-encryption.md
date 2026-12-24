# TOTP secrets encrypted at rest — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Store TOTP secrets encrypted under a dedicated, replaceable key, without anybody enrolling again.

**Architecture:** A small module, `secret_box.py`, owns the key ring and the envelope. `mfa.py` gets one function to store a secret and one to read it; the routes use only those. A startup step rewrites cleartext and old-key rows.

**Tech Stack:** FastAPI + SQLModel, Alembic, `cryptography` (AESGCM), pytest via `uv`.

**Spec:** `../specs/2026-12-24-mfa-encryption-passkeys-design.md`, "TOTP secrets".

## Global Constraints

- Issue first, assigned; branch `feat/mfa-secret-encryption` from an updated `main`, pushed empty before its first commit; every commit body has `Refs #<issue>`. No attribution lines. PR only after the owner approves the diff.
- `MFA_ENCRYPTION_KEYS`: comma-separated base64 (standard or URL-safe, padding optional), each exactly 32 bytes; first encrypts, all decrypt; empty = cleartext.
- Envelope `v1:<8 hex key id>:<base64url(nonce12 + ciphertext + tag)>`; AAD `b"ipmaze:user.mfa_secret:" + user.id.bytes`.
- No key, secret or envelope in a log line, an error or an audit row. The key id may appear.
- The default lives in Python only, never in `docker-compose.yml`.
- `uv run alembic check` always runs after `uv run alembic upgrade head`, on a throwaway `DATABASE_FILE`, as in `verify-backend.yml`.
- Behaviour with the variable empty is exactly today's.
- **No self-hosted installation loses data from this change** (the owner's rule, 2026-12-24): an upgrade changes nothing but `user.mfa_secret`, no row of any table disappears, and a lost key costs the affected accounts their two-factor, never the app or its data.
- Lock and sync with a uv that reads `exclude-newer = "7 days"`: 0.8.13 can't, and rewrites `uv.lock` without the cooldown.

## Review Focus

1. **The key is removed or mistyped after rows were encrypted**: startup stops, names `MFA_ENCRYPTION_KEYS` and the missing key id, changes no row, and says how to get back in when the key is gone for good. Task 3.
2. **A key replaced as `new,old`**: every account's authenticator keeps working, and `old` can be dropped after one start. Task 3.
3. **A key pasted with spaces, a trailing comma or a newline**: accepted; a key of the wrong length is refused at startup with its position in the list, never its value. Task 1.
4. **An enrolment left halfway (secret stored, code not confirmed) across the upgrade**: the QR already scanned still confirms. Task 3.
5. **Two replicas starting together, or somebody enrolling during the rewrite**: no secret is overwritten. Task 3.

---

### Task 1: The key ring

**Files:** Create `backend/secret_box.py`, `backend/tests/test_secret_box.py`. Modify `backend/pyproject.toml`, `backend/uv.lock` (declare `cryptography>=49`, already locked through PyJWT).

**Interfaces — Produces:**
```python
class SecretBoxError(RuntimeError): ...          # message safe to log
class UnknownKey(SecretBoxError): key_id: str
def is_encrypted(value: str) -> bool             # starts with "v1:"
class KeyRing:
    primary_id: str
    def encrypt(self, plaintext: str, aad: bytes) -> str
    def decrypt(self, value: str, aad: bytes) -> str
    def is_current(self, value: str) -> bool     # encrypted under the first key
def load_key_ring(raw: str | None) -> KeyRing | None   # None when empty
```

- [ ] **Step 1: Write the failing tests**
```python
def test_round_trip_and_length():
    box = load_key_ring(KEY_A); v = box.encrypt("A" * 32, b"u1")
    assert box.decrypt(v, b"u1") == "A" * 32 and len(v) == 92 and v.startswith(f"v1:{box.primary_id}:")
def test_every_encryption_differs():            # fresh nonce
    assert box.encrypt("x", b"u1") != box.encrypt("x", b"u1")
def test_another_rows_value_does_not_open():    # AAD
    with pytest.raises(SecretBoxError): box.decrypt(box.encrypt("x", b"u1"), b"u2")
def test_a_changed_character_does_not_open()    # flip one byte of the payload: SecretBoxError
def test_old_key_still_opens_and_new_key_encrypts():
    old = load_key_ring(KEY_A).encrypt("x", b"u"); ring = load_key_ring(f"{KEY_B},{KEY_A}")
    assert ring.decrypt(old, b"u") == "x" and not ring.is_current(old)
    assert ring.is_current(ring.encrypt("x", b"u"))
def test_unknown_key_names_its_id()             # UnknownKey, .key_id == the id in the envelope
def test_spaces_newline_trailing_comma_are_fine()   # f" {KEY_A} ,\n{KEY_B}, "
@pytest.mark.parametrize("raw", ["", "  ", None])   # -> None
def test_a_bad_key_is_refused_by_position_not_value():
    with pytest.raises(SecretBoxError) as e: load_key_ring(f"{KEY_A},c2hvcnQ=")
    assert "MFA_ENCRYPTION_KEYS" in str(e.value) and "2" in str(e.value) and "c2hvcnQ" not in str(e.value)
def test_a_repeated_key_is_refused()
```
- [ ] **Step 2:** `cd backend && uv run pytest tests/test_secret_box.py -q` → FAIL, module missing.
- [ ] **Step 3:** Implement the interface with `cryptography.hazmat.primitives.ciphers.aead.AESGCM`. `InvalidTag` and malformed base64 both become `SecretBoxError`.
- [ ] **Step 4:** Same command → PASS. `uv lock --check` → exit 0.
- [ ] **Step 5:** Commit `chore: add a key ring for secrets stored in the database`.

### Task 2: Enrolment and codes go through it

**Files:** Modify `backend/mfa.py`, `backend/routers/mfa.py` (`_claim_totp`, `mfa_setup`, `mfa_enable`), `backend/models.py` (`User.mfa_secret`, `max_length=255` and its comment), `backend/api_errors/auth.py`, `frontend/src/i18n/locales/*/errors.json`. Create one Alembic revision (check the head first: `uv run alembic heads`, `a1faca1ccde3` when this was written). Test `backend/tests/test_mfa_encryption.py`.

**Interfaces**
- Consumes: Task 1.
- Produces, in `mfa.py`: `KEY_RING: KeyRing | None` (module level, read from the environment, replaceable in tests); `seal_secret(user_id: UUID, secret: str) -> str`; `open_secret(user_id: UUID, stored: str) -> str` (returns a cleartext value as it is). Error code `mfa_secret_unreadable`, 503, "Two-factor codes can't be checked right now. Contact the administrator."

- [ ] **Step 1: Write the failing tests** (`user_client`, `monkeypatch.setattr(mfa, "KEY_RING", …)`, codes from `pyotp`)
```python
def test_with_a_key_the_row_is_encrypted_and_the_answer_is_not():
    # POST /api/users/me/mfa/setup: body["secret"] is base32, in the otpauth_uri too;
    # the row starts with "v1:" and doesn't contain body["secret"]
def test_enable_login_and_disable_work_with_a_key()      # the whole path; disable leaves mfa_secret NULL
def test_without_a_key_everything_is_as_before()         # row == body["secret"]
def test_a_cleartext_row_still_verifies_once_a_key_is_set()
def test_an_unreadable_secret_is_a_503_and_spends_nothing():
    # ring swapped for another key: POST /api/login/mfa → 503 mfa_secret_unreadable,
    # no session cookie, mfa_last_used_step unchanged, no failed attempt counted by mfa_lockout
def test_a_recovery_code_still_signs_in_when_the_secret_is_unreadable()
```
- [ ] **Step 2:** `uv run pytest tests/test_mfa_encryption.py -q` → FAIL.
- [ ] **Step 3:** Implement. `mfa_setup` keeps the cleartext in a local variable for its answer. The migration only widens the column with `batch_alter_table`; its downgrade refuses while an encrypted row exists (a 64-character column would cut it on PostgreSQL). On SQLite this rebuilds `user`, which most tables point at: add to `tests/test_migrations_keep_rows.py` a populated database (an account with two-factor on, its workspace membership, API token, a site and a host) upgraded across this revision, every row of every table the same before and after, and again with the upgrade failing after the rebuild. Run `uv run python -m api_errors export` and translate the code in the six languages.
- [ ] **Step 4:** `uv run pytest tests/test_mfa_encryption.py tests/test_mfa.py tests/test_mfa_lockout.py tests/test_api_errors.py tests/test_migrations_keep_rows.py -q` → PASS. `uv run alembic check` → no new operations.
- [ ] **Step 5:** Commit `feat: encrypt the two-factor secrets with a key of their own`.

### Task 3: Existing rows, and changing the key

**Files:** Modify `backend/mfa.py`, `backend/main.py` (`lifespan`, right after `bonds.backfill_bond_devices`). Test `backend/tests/test_mfa_encryption_startup.py`.

**Interfaces — Produces:** `reseal_secrets(session: Session) -> int`, the number of rows rewritten; raises `SecretBoxError` before writing anything when a row can't be opened, or is encrypted and no key is set. `reset_unreadable(session: Session) -> int`: turns two-factor off for the accounts whose secret no configured key opens, one audit row each, nothing else; run by hand as `python -m mfa reset-unreadable` in the container, never by the app. The startup error names it, after "put the missing key back".

- [ ] **Step 1: Write the failing tests**
```python
def test_cleartext_rows_are_encrypted_once()          # returns 2, then 0; both users' codes verify
def test_a_new_first_key_takes_over():                # ring "B,A": all rows is_current; then ring "B" alone still opens them
def test_a_pending_enrolment_is_kept()                # mfa_enabled False: rewritten, /enable accepts a code of the same secret
def test_a_missing_key_stops_before_any_write():
    # one cleartext row and one under an unknown key: SecretBoxError naming MFA_ENCRYPTION_KEYS and the key id; both rows unchanged
def test_encrypted_rows_and_no_key_stop_the_startup()
def test_a_secret_changed_meanwhile_is_not_overwritten():
    # change the row between the read and the UPDATE: the new value stays, the call doesn't fail
def test_no_key_and_enrolled_users_warns_without_names()   # caplog: MFA_ENCRYPTION_KEYS in it, no username
def test_reset_unreadable_touches_only_what_no_key_opens():
    # three accounts: cleartext, current key, unknown key. Returns 1; only the third has two-factor off
    # (secret, codes, step NULL), its password, sites and API tokens unchanged; startup then succeeds
```
- [ ] **Step 2:** `uv run pytest tests/test_mfa_encryption_startup.py -q` → FAIL.
- [ ] **Step 3:** Implement: first pass opens every row, second pass writes with `UPDATE … WHERE id = :id AND mfa_secret = :seen`. `lifespan` lets the error end the startup.
- [ ] **Step 4:** Same command → PASS; then the whole suite, `uv run pytest -q` → PASS.
- [ ] **Step 5:** Commit `feat: encrypt the two-factor secrets already stored, and move them to a new key`.

### Task 4: Documentation

**Files:** `docs/configuration.md`, `.env.example`, `backend/.env.example`, `docs/authentication.md`, `docs/installation.md`, `SECURITY.md:32-36`, `backend/CLAUDE.md:88`, `backend/mfa.py` docstring.

- [ ] **Step 1:** Write, in these files: how to make a key (`openssl rand -base64 32`); keep it apart from the database backup, and keep an old key as long as a backup that needs it; to change it, put the new one first, restart, then drop the old one; what a lost key means (the app doesn't start; `docker compose run --rm ipmaze python -m mfa reset-unreadable` turns two-factor off for the accounts it locked, which sign in with their password and set it up again; nothing else depends on the key); copy the database before upgrading; going back to an older release needs a backup from before the key; backups made earlier still hold cleartext secrets. `SECURITY.md`: cleartext only when no key is set.
- [ ] **Step 2:** `git grep -niE "clear ?text|clear text" -- docs SECURITY.md backend/CLAUDE.md backend/mfa.py backend/models.py` → every hit about TOTP says "when no key is set".
- [ ] **Step 3:** From the repo root, with the variable unset → both pass: `docker build -t ipmaze:mfa . && .github/scripts/smoke-test-image.sh ipmaze:mfa`; `.github/api-contract/run.sh`, on SQLite and again with `DATABASE_URL` on a throwaway `postgres:17-alpine`.
- [ ] **Step 4:** Commit `docs: how to encrypt the two-factor secrets and change the key`.
