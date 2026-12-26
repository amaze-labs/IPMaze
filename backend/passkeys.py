"""Passkeys (WebAuthn) for local accounts: where they can be used, which
algorithms are offered, the challenge and the check of an answer to it: a new
passkey (`check_registration`) or one that signs (`check_assertion`).

A passkey is tied to one address, the RP ID, and a browser only makes one on
https with a domain name, or on `localhost`. Both the RP ID and the origin come
from ``PUBLIC_BASE_URL``, never from the request (as for emailed links, #336):
the ``Host`` header is the caller's to choose.

A challenge is in a signed cookie, not in the database, which so holds nothing
for whoever only asks. Answering it writes its id down (`UsedChallenge`): one
challenge takes one answer, right or wrong.
"""

from __future__ import annotations

import json
import os
import re
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit

import idna
import jwt
from fastapi import Request, Response
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, delete, select
from webauthn import verify_authentication_response, verify_registration_response
from webauthn.helpers import (
    base64url_to_bytes,
    bytes_to_base64url,
    decode_credential_public_key,
    parse_authentication_credential_json,
)
from webauthn.helpers.cose import COSEAlgorithmIdentifier
from webauthn.helpers.decode_credential_public_key import DecodedRSAPublicKey
from webauthn.helpers.structs import AuthenticatorTransport, CredentialDeviceType

import mailer
from api_errors import api_error
from audit import record_audit
from db_lock import lock_row
from dependencies import (
    ALGORITHM,
    COOKIE_SECURE,
    SECRET_KEY,
    auth_config,
    clear_security_cookie,
    set_security_cookie,
)
from logging_config import request_id_var
from models import PasskeyUnusableReason, UsedChallenge, User, UserPasskey

DISABLED_VARIABLE = "PASSKEY_DISABLED_ALGORITHMS"

# In the order they are offered: post-quantum first. ES256 is last and is there
# because most password managers make nothing else. Never EdDSA. This list goes
# to the library on every call: its own default differs.
_ALGORITHMS = {
    "ML-DSA-65": COSEAlgorithmIdentifier.ML_DSA_65,
    "ML-DSA-87": COSEAlgorithmIdentifier.ML_DSA_87,
    "ML-DSA-44": COSEAlgorithmIdentifier.ML_DSA_44,
    "ES384": COSEAlgorithmIdentifier.ECDSA_SHA_384,
    "RS256": COSEAlgorithmIdentifier.RSASSA_PKCS1_v1_5_SHA_256,
    "ES256": COSEAlgorithmIdentifier.ECDSA_SHA_256,
}
_DEFAULT_PORTS = {"https": 443, "http": 80}
# A last label that is a number makes the host an IPv4 address for a browser,
# short forms such as `10.5` included.
_IPV4_RE = re.compile(r"(^|\.)(\d+|0x[0-9a-f]*)\.?$")

CHALLENGE_TTL_SECONDS = 300
# Longer than the challenge: an answer that comes late is told so, instead of
# looking like one without a challenge.
CHALLENGE_COOKIE_SECONDS = 600
# `__Secure-` as for the MFA one: its path is narrower than `/`.
CHALLENGE_COOKIE = "__Secure-ipmaze_passkey" if COOKIE_SECURE else "ipmaze_passkey"
# Only sent where that kind of challenge is answered.
_CHALLENGE_PATHS = {
    "login": "/api/login/passkey",
    "register": "/api/users/me",
    "proof": "/api/users/me",
}

# The most an account can have.
PASSKEY_LIMIT = 20
_RSA_MIN_BITS = 2048
# WebAuthn's own limit.
_CREDENTIAL_ID_MAX = 1023

# The longest real field is an ML-DSA-87 signature, about 6200 characters.
_FIELD_MAX = 16_384
# How the library's messages start. Only the word on the right is kept: the
# rest of a message quotes what the client sent.
_REASONS = {
    "Client data challenge": "challenge",
    "Unexpected client data origin": "origin",
    "Unexpected RP ID hash": "rp_id",
    "User verification is required": "user_verification",
    "Could not verify authentication signature": "signature",
    "Unsupported credential public key alg": "algorithm",
}


class PasskeyRefused(Exception):
    """An answer that isn't accepted. `reason` is one of our own words, for the
    audit log: the caller of the API is never told which."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


@dataclass(frozen=True)
class RelyingParty:
    rp_id: str
    origin: str


def allowed_algorithms() -> list[COSEAlgorithmIdentifier]:
    """What is offered and accepted: all but PASSKEY_DISABLED_ALGORITHMS."""
    names = os.getenv(DISABLED_VARIABLE, "").upper().replace("_", "-").split(",")
    disabled = {name.strip() for name in names} - {""}
    if unknown := sorted(disabled - _ALGORITHMS.keys()):
        # A typo would leave on what the operator means to turn off.
        raise RuntimeError(
            f"{DISABLED_VARIABLE}: unknown {', '.join(unknown)}. "
            f"Allowed values: {', '.join(_ALGORITHMS)}."
        )
    return [alg for name, alg in _ALGORITHMS.items() if name not in disabled]


def relying_party() -> RelyingParty | None:
    """The address passkeys are made for, or None where they can't be used."""
    url = mailer.public_base_url()
    if auth_config.mode != "local" or url is None or not allowed_algorithms():
        return None
    parts = urlsplit(url)
    try:
        host, port = parts.hostname or "", parts.port
        if not host.isascii():
            host = idna.encode(host, uts46=True).decode()
    except ValueError:  # a port that is no number, a name that is no domain
        return None
    if ":" in host or _IPV4_RE.search(host):
        return None
    if parts.scheme != "https" and host != "localhost":
        return None
    # As the browser writes it: the default port left out.
    suffix = "" if port in (None, _DEFAULT_PORTS[parts.scheme]) else f":{port}"
    return RelyingParty(rp_id=host, origin=f"{parts.scheme}://{host}{suffix}")


def required_relying_party() -> RelyingParty:
    """`relying_party()`, or the 403 that says why there is none."""
    if auth_config.mode == "oidc":
        raise api_error("passkey_managed_by_idp")
    found = relying_party()
    if found is None:
        raise api_error("passkey_unavailable")
    return found


def session_claims(user: User, *, passkey: bool) -> dict:
    """What `create_access_token` signs for a session of this user. `how` is
    there only for a session opened with a passkey; `verify_jwt` reads it into
    `request.state.signed_in_with`."""
    claims = {"user_id": user.id, "username": user.username, "sv": user.session_version}
    return claims | {"how": "passkey"} if passkey else claims


def unusable_reason(passkey: UserPasskey) -> PasskeyUnusableReason | None:
    """Why it can't be asked for here, or None when it can: it was made for
    another address than the one the installation has now (or there is none for
    passkeys), else with an algorithm turned off."""
    party = relying_party()
    if party is None or passkey.rp_id != party.rp_id:
        return "address"
    return None if passkey.algorithm in allowed_algorithms() else "algorithm"


def is_usable(passkey: UserPasskey) -> bool:
    return unusable_reason(passkey) is None


def start_challenge(
    response: Response, kind: str, user: User | None, *, proved_by: str | None = None
) -> bytes:
    """A new challenge, in a cookie on `response`. `kind` is "login",
    "register" or "proof"; only that kind, and that user, can answer it.
    `proved_by` is what `require_proof` returned, for a "register" one."""
    challenge = secrets.token_bytes(32)
    token = jwt.encode(
        {
            # `verify_jwt` refuses a token with a purpose: never a session.
            "purpose": f"passkey:{kind}",
            "user_id": str(user.id) if user else None,
            "challenge": bytes_to_base64url(challenge),
            "proved_by": proved_by,
            "jti": secrets.token_urlsafe(16),
            "exp": datetime.now(timezone.utc) + timedelta(seconds=CHALLENGE_TTL_SECONDS),
        },
        SECRET_KEY,
        algorithm=ALGORITHM,
    )
    set_security_cookie(
        response, CHALLENGE_COOKIE, token, CHALLENGE_COOKIE_SECONDS, path=_CHALLENGE_PATHS[kind]
    )
    return challenge


def take_challenge(
    request: Request, response: Response, session: Session, kind: str, user: User | None
) -> bytes:
    """The challenge this request answers, used up by the call: call it before
    anything of the answer is checked. COMMITS `session`. Raises
    `passkey_challenge_expired`, or `PasskeyRefused` for any other reason."""
    return base64url_to_bytes(_take(request, response, session, kind, user)["challenge"])


def take_register_challenge(
    request: Request, response: Response, session: Session, user: User
) -> tuple[bytes, str]:
    """`take_challenge` for a new passkey, with the proof its options were
    given for."""
    claims = _take(request, response, session, "register", user)
    return base64url_to_bytes(claims["challenge"]), claims["proved_by"]


def _take(
    request: Request, response: Response, session: Session, kind: str, user: User | None
) -> dict:
    try:
        claims = jwt.decode(
            request.cookies.get(CHALLENGE_COOKIE, ""), SECRET_KEY, algorithms=[ALGORITHM],
            # Checked below, once it is known to be the right challenge.
            options={"verify_exp": False},
        )
    except (jwt.PyJWTError, ValueError, RecursionError):
        raise PasskeyRefused("challenge") from None
    if claims.get("purpose") != f"passkey:{kind}" or claims.get("user_id") != (
        str(user.id) if user else None
    ):
        raise PasskeyRefused("challenge")
    now, expires = datetime.now(timezone.utc), datetime.fromtimestamp(claims["exp"], timezone.utc)
    if now >= expires:
        # 403 for who is signed in: a 401 tells the web app they no longer are (#455).
        raise api_error("passkey_challenge_expired", status_code=403 if user else None)

    session.exec(delete(UsedChallenge).where(UsedChallenge.expires_at < now))
    # The primary key decides between two answers sent at once. Kept past the
    # challenge's own end, so that the cleanup never drops one still good.
    kept = timedelta(seconds=CHALLENGE_COOKIE_SECONDS - CHALLENGE_TTL_SECONDS)
    session.add(UsedChallenge(jti=claims["jti"], expires_at=expires + kept))
    try:
        session.commit()
    except IntegrityError:
        session.rollback()
        raise PasskeyRefused("challenge_used") from None
    clear_security_cookie(response, CHALLENGE_COOKIE, path=_CHALLENGE_PATHS[kind])
    return claims


def _known_fields(credential: dict, *names: str) -> dict:
    """The fields of an answer that are read, those of `response` being `names`,
    each a string of a sane length: nothing else the client sent reaches the
    library."""
    response = credential.get("response")
    if not isinstance(response, dict):
        raise PasskeyRefused("malformed")
    fields = {name: credential.get(name) for name in ("id", "rawId", "type")}
    answer = {name: response.get(name) for name in names}
    if response.get("userHandle") is not None:
        answer["userHandle"] = response["userHandle"]
    for value in (*fields.values(), *answer.values()):
        if not isinstance(value, str) or len(value) > _FIELD_MAX:
            raise PasskeyRefused("malformed")
    return fields | {"response": answer}


def _reason(exc: Exception) -> str:
    message = str(exc)
    return next((r for start, r in _REASONS.items() if message.startswith(start)), "invalid")


def _known_transports(credential: dict) -> list[str]:
    """Only a hint of where to look for the passkey: what isn't one is left
    out, never a reason to refuse it."""
    sent = credential["response"].get("transports")
    return [t.value for t in AuthenticatorTransport if isinstance(sent, list) and t.value in sent]


def check_registration(credential: dict, challenge: bytes, *, user: User, name: str) -> UserPasskey:
    """The new passkey that answered `challenge`, for the caller to store.
    Raises `PasskeyRefused`. An attestation is not asked for."""
    party = required_relying_party()
    answer = _known_fields(credential, "clientDataJSON", "attestationObject")
    try:
        verified = verify_registration_response(
            credential=answer,
            expected_challenge=challenge,
            expected_rp_id=party.rp_id,
            expected_origin=party.origin,
            require_user_verification=True,
            supported_pub_key_algs=allowed_algorithms(),
        )
        key = decode_credential_public_key(verified.credential_public_key)
    except Exception as exc:  # whatever the library makes of a client's bytes
        raise PasskeyRefused(_reason(exc)) from None
    if key.alg not in allowed_algorithms():
        raise PasskeyRefused("algorithm")
    if isinstance(key, DecodedRSAPublicKey) and (
        int.from_bytes(key.n, "big").bit_length() < _RSA_MIN_BITS
    ):
        raise PasskeyRefused("rsa_size")
    if not 0 < len(verified.credential_id) <= _CREDENTIAL_ID_MAX:
        raise PasskeyRefused("credential_id")
    transports = _known_transports(credential)
    return UserPasskey(
        user_id=user.id,
        name=name,
        credential_id=verified.credential_id,
        public_key=verified.credential_public_key,
        algorithm=int(key.alg),
        sign_count=verified.sign_count,
        transports=json.dumps(transports) if transports else None,
        rp_id=party.rp_id,
        backup_eligible=verified.credential_device_type == CredentialDeviceType.MULTI_DEVICE,
        backed_up=verified.credential_backed_up,
    )


def check_assertion(
    session: Session, credential: dict, challenge: bytes, *, user: User | None
) -> tuple[User, UserPasskey]:
    """Whose passkey answered `challenge`, and which. `user` is None at sign-in,
    where the passkey says who it is; otherwise it has to be one of theirs.
    Raises `PasskeyRefused`. The caller commits, and until then holds the row of
    the user, read again here. Always the user before the passkey: two requests
    that took them in different orders would wait for each other."""
    party = required_relying_party()
    credential = _known_fields(credential, "clientDataJSON", "authenticatorData", "signature")
    try:
        parsed = parse_authentication_credential_json(credential)
    except Exception:  # whatever the library makes of a client's bytes
        raise PasskeyRefused("malformed") from None

    same_credential = UserPasskey.credential_id == parsed.raw_id
    owner_id = session.exec(select(UserPasskey.user_id).where(same_credential)).first()
    if owner_id is None or (user is not None and user.id != owner_id):
        raise PasskeyRefused("unknown_credential")
    lock_row(session, User, owner_id, key_share=True)
    owner = session.get(User, owner_id, populate_existing=True)
    # Read only now: it may have been removed while this request waited.
    passkey = session.exec(
        select(UserPasskey).where(same_credential).execution_options(populate_existing=True)
    ).first()
    if owner is None or passkey is None:
        raise PasskeyRefused("unknown_credential")
    # The library doesn't look at it. An authenticator may leave it out only
    # where it was told which passkeys to use, so never at sign-in.
    handle = parsed.response.user_handle
    if handle != owner.id.bytes and not (handle is None and user is not None):
        raise PasskeyRefused("user_handle")
    if passkey.rp_id != party.rp_id:
        raise PasskeyRefused("rp_id")
    # Turned off since it was registered: refused at once.
    if passkey.algorithm not in allowed_algorithms():
        raise PasskeyRefused("algorithm")

    try:
        verified = verify_authentication_response(
            credential=credential,
            expected_challenge=challenge,
            expected_rp_id=party.rp_id,
            expected_origin=party.origin,
            credential_public_key=passkey.public_key,
            # The counter is compared below: the library would refuse.
            credential_current_sign_count=0,
            require_user_verification=True,
        )
    except Exception as exc:
        raise PasskeyRefused(_reason(exc)) from None

    # A copied passkey, or only one that is synced between devices: worth a
    # line, not worth locking anybody out.
    stored, received = passkey.sign_count, verified.new_sign_count
    if stored and received <= stored:
        record_audit(
            session,
            category="security",
            action="auth.passkey.counter_not_increasing",
            actor_user_id=owner.id,
            actor_label=owner.username,
            target_type="passkey",
            target_id=str(passkey.id),
            request_id=request_id_var.get(),
            metadata={"stored": stored, "received": received},
        )
    passkey.sign_count = received
    passkey.backed_up = verified.credential_backed_up
    passkey.last_used_at = datetime.now(timezone.utc)
    session.add(passkey)
    return owner, passkey


def email_text(username: str, name: str, *, added: bool, when: datetime) -> str:
    """What the account's owner is told, in case it wasn't them. No link, and
    nothing of the passkey but the name they gave it."""
    change, advice = (
        ("added to", "remove the passkey in Settings")
        if added
        else ("removed from", "check your passkeys in Settings: remove any you don't recognise")
    )
    return (
        f"Hi {username},\n\n"
        f"A passkey was {change} your IPMaze account.\n\n"
        f"Name: {name}\n"
        f"Time: {when:%Y-%m-%d %H:%M} UTC\n\n"
        f"If it wasn't you, change your password and {advice}. "
        "If Settings asks for something you don't have, whoever runs the installation can remove "
        "it for you.\n"
    )


# After the import of `dependencies`, which reads backend/.env. A name that
# can't be used stops the start here.
allowed_algorithms()
