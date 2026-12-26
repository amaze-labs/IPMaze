"""A browser and its authenticator, in software, for the passkey tests.

It answers the options of a ceremony with the JSON a browser would send, built
byte by byte and really signed, so `webauthn` itself verifies it. It checks
nothing about the site that asks: a test makes a wrong answer by giving it
another `rp_id` or `origin`.
"""

from __future__ import annotations

import hashlib
import json
import secrets
from typing import Any
from uuid import UUID

from cryptography.hazmat.primitives.asymmetric import ec, ed25519, mldsa, padding, rsa
from cryptography.hazmat.primitives.hashes import SHA256, SHA384
from sqlmodel import Session, select
from webauthn import generate_registration_options, verify_registration_response
from webauthn.helpers import (
    base64url_to_bytes,
    bytes_to_base64url,
    encode_cbor,
    options_to_json_dict,
)
from webauthn.helpers.cose import COSEAlgorithmIdentifier

ES256, EDDSA, ES384, RS256 = -7, -8, -35, -257
# Algorithm: the curve, its COSE number, the bytes of a coordinate, the hash.
_ECDSA = {
    ES256: (ec.SECP256R1, 1, 32, SHA256),
    ES384: (ec.SECP384R1, 2, 48, SHA384),
}
_ML_DSA = {
    -48: mldsa.MLDSA44PrivateKey,
    -49: mldsa.MLDSA65PrivateKey,
    -50: mldsa.MLDSA87PrivateKey,
}

# Authenticator data flags. Backup eligible and backed up: a synced passkey,
# which is what most people have.
_UP, _UV, _BE, _BS, _AT = 0x01, 0x04, 0x08, 0x10, 0x40


def _new_key(alg: int, rsa_bits: int) -> Any:
    if alg in _ECDSA:
        return ec.generate_private_key(_ECDSA[alg][0]())
    if alg == EDDSA:  # never offered: for a wrong answer
        return ed25519.Ed25519PrivateKey.generate()
    if alg == RS256:
        return rsa.generate_private_key(public_exponent=65537, key_size=rsa_bits)
    return _ML_DSA[alg].generate()


class SoftAuthenticator:
    """Holds one passkey, made with the algorithm `alg` (a COSE number)."""

    def __init__(self, alg: int, *, rp_id: str, origin: str, rsa_bits: int = 2048):
        self.alg = alg
        self.rp_id = rp_id
        self.origin = origin
        self.credential_id = secrets.token_bytes(32)
        self.user_handle = b""  # the account's, learnt in `create`
        self._key = _new_key(alg, rsa_bits)

    def create(self, options: dict, *, uv: bool = True) -> dict:
        """`navigator.credentials.create()`"""
        if self.alg not in [param["alg"] for param in options["pubKeyCredParams"]]:
            raise ValueError(f"The site doesn't offer the algorithm {self.alg}")
        self.user_handle = base64url_to_bytes(options["user"]["id"])
        attested = (
            bytes(16)  # AAGUID: none, as with attestation "none"
            + len(self.credential_id).to_bytes(2, "big")
            + self.credential_id
            + encode_cbor(self._cose_key())
        )
        auth_data = self._authenticator_data(uv, 0, _AT) + attested
        return self._credential({
            "clientDataJSON": self._client_data("webauthn.create", options),
            "attestationObject": encode_cbor(
                {"fmt": "none", "attStmt": {}, "authData": auth_data}
            ),
        }, transports=["internal", "hybrid"])

    def get(
        self, options: dict, *, uv: bool = True, sign_count: int = 0,
        user_handle: bytes | None = None,
    ) -> dict:
        """`navigator.credentials.get()`; `user_handle` replaces the account's."""
        auth_data = self._authenticator_data(uv, sign_count)
        client_data = self._client_data("webauthn.get", options)
        return self._credential({
            "clientDataJSON": client_data,
            "authenticatorData": auth_data,
            "signature": self._sign(auth_data + hashlib.sha256(client_data).digest()),
            "userHandle": self.user_handle if user_handle is None else user_handle,
        })

    def _credential(self, response: dict[str, bytes], **extra: Any) -> dict:
        credential_id = bytes_to_base64url(self.credential_id)
        return {
            "id": credential_id,
            "rawId": credential_id,
            "type": "public-key",
            "authenticatorAttachment": "platform",
            "clientExtensionResults": {},
            "response": {k: bytes_to_base64url(v) for k, v in response.items()} | extra,
        }

    def _client_data(self, kind: str, options: dict) -> bytes:
        return json.dumps({
            "type": kind, "challenge": options["challenge"],
            "origin": self.origin, "crossOrigin": False,
        }).encode()

    def _authenticator_data(self, uv: bool, sign_count: int, more_flags: int = 0) -> bytes:
        flags = _UP | _BE | _BS | more_flags | (_UV if uv else 0)
        return (
            hashlib.sha256(self.rp_id.encode()).digest()
            + bytes([flags])
            + sign_count.to_bytes(4, "big")
        )

    def _cose_key(self) -> dict[int, Any]:
        """Labels: 1 = key type, 3 = algorithm, below zero what the type says."""
        public = self._key.public_key()
        if self.alg in _ECDSA:
            _, curve, size, _ = _ECDSA[self.alg]
            point = public.public_numbers()
            return {
                1: 2, 3: self.alg, -1: curve,
                -2: point.x.to_bytes(size, "big"), -3: point.y.to_bytes(size, "big"),
            }
        if self.alg == EDDSA:
            return {1: 1, 3: self.alg, -1: 6, -2: public.public_bytes_raw()}
        if self.alg == RS256:
            numbers = public.public_numbers()
            return {
                1: 3, 3: self.alg,
                -1: numbers.n.to_bytes(public.key_size // 8, "big"), -2: numbers.e.to_bytes(3, "big"),
            }
        return {1: 7, 3: self.alg, -1: public.public_bytes_raw()}

    def _sign(self, data: bytes) -> bytes:
        if self.alg in _ECDSA:
            return self._key.sign(data, ec.ECDSA(_ECDSA[self.alg][3]()))
        if self.alg == RS256:
            return self._key.sign(data, padding.PKCS1v15(), SHA256())
        return self._key.sign(data)


def add_passkey(username: str, authenticator: SoftAuthenticator, **columns: Any) -> UUID:
    """Give the account the authenticator's passkey, without the routes: the
    row a registration would leave. `columns` replaces some of its values."""
    from dependencies import engine
    from models import User, UserPasskey

    with Session(engine) as s:
        user = s.exec(select(User).where(User.username == username)).one()
        options = generate_registration_options(
            rp_id=authenticator.rp_id, rp_name="IPMaze", user_name=username,
            user_id=user.id.bytes,
            supported_pub_key_algs=[COSEAlgorithmIdentifier(authenticator.alg)],
        )
        made = verify_registration_response(
            credential=authenticator.create(options_to_json_dict(options)),
            expected_challenge=options.challenge,
            expected_rp_id=authenticator.rp_id, expected_origin=authenticator.origin,
            require_user_verification=True,
            supported_pub_key_algs=[COSEAlgorithmIdentifier(authenticator.alg)],
        )
        row = UserPasskey(**{
            "user_id": user.id, "name": "Laptop", "credential_id": made.credential_id,
            "public_key": made.credential_public_key, "algorithm": authenticator.alg,
            "sign_count": made.sign_count, "rp_id": authenticator.rp_id,
            "backup_eligible": True, "backed_up": made.credential_backed_up,
        } | columns)
        s.add(row)
        s.commit()
        return row.id
