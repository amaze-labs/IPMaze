"""Secrets the app must read back, encrypted before they reach the database.

A key ring is a list of 32-byte keys: the first one encrypts, all of them
decrypt, so a key can be replaced while values written under the old one are
still around. An encrypted value is

    v1:<key id>:<base64url(nonce + ciphertext + tag)>        (AES-256-GCM)

The key id is the start of the key's SHA-256, so nobody has to name keys. The
`aad` ties a value to its row: copied to another one, it doesn't open.

No message here carries a key, a secret or an encrypted value.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import secrets
from typing import Optional

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

KEYS_VARIABLE = "MFA_ENCRYPTION_KEYS"
_PREFIX = "v1:"
_KEY_BYTES = 32
_NONCE_BYTES = 12


class SecretBoxError(RuntimeError):
    """The message is safe to log."""


class UnknownKey(SecretBoxError):
    def __init__(self, key_id: str):
        super().__init__(f"No key in {KEYS_VARIABLE} has the id {key_id}")
        self.key_id = key_id


def is_encrypted(value: str) -> bool:
    return value.startswith(_PREFIX)


def _b64decode(text: str) -> bytes:
    """Standard or URL-safe alphabet, with or without the padding."""
    text = text.rstrip("=").replace("-", "+").replace("_", "/")
    return base64.b64decode(text + "=" * (-len(text) % 4), validate=True)


class KeyRing:
    def __init__(self, keys: list[bytes]):
        self._keys = {hashlib.sha256(key).hexdigest()[:8]: AESGCM(key) for key in keys}
        self.primary_id = next(iter(self._keys))
        self.size = len(self._keys)

    def encrypt(self, plaintext: str, aad: bytes) -> str:
        nonce = secrets.token_bytes(_NONCE_BYTES)
        sealed = nonce + self._keys[self.primary_id].encrypt(nonce, plaintext.encode(), aad)
        payload = base64.urlsafe_b64encode(sealed).decode().rstrip("=")
        return f"{_PREFIX}{self.primary_id}:{payload}"

    def decrypt(self, value: str, aad: bytes) -> str:
        key_id, _, payload = value.removeprefix(_PREFIX).partition(":")
        if key_id not in self._keys:
            raise UnknownKey(key_id)
        try:
            sealed = _b64decode(payload)
            nonce, ciphertext = sealed[:_NONCE_BYTES], sealed[_NONCE_BYTES:]
            return self._keys[key_id].decrypt(nonce, ciphertext, aad).decode()
        except (InvalidTag, ValueError):
            raise SecretBoxError(
                "An encrypted value was changed, or belongs to another row"
            ) from None

    def is_current(self, value: str) -> bool:
        return value.startswith(f"{_PREFIX}{self.primary_id}:")


def load_key_ring(raw: Optional[str]) -> Optional[KeyRing]:
    """The keys of MFA_ENCRYPTION_KEYS, or None when it is empty."""
    keys: list[bytes] = []
    for position, text in enumerate((raw or "").split(","), start=1):
        if not (text := text.strip()):
            continue
        try:
            key = _b64decode(text)
        except (binascii.Error, ValueError):
            key = b""
        if len(key) != _KEY_BYTES:
            raise SecretBoxError(
                f"{KEYS_VARIABLE}: key number {position} is not {_KEY_BYTES} bytes in base64. "
                "Make one with: openssl rand -base64 32"
            )
        if key in keys:
            raise SecretBoxError(f"{KEYS_VARIABLE}: key number {position} is there twice")
        keys.append(key)
    return KeyRing(keys) if keys else None
