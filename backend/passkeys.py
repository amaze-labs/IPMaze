"""Passkeys (WebAuthn) for local accounts: where they can be used and which
algorithms are offered.

A passkey is tied to one address, the RP ID, and a browser only makes one on
https with a domain name, or on `localhost`. Both the RP ID and the origin come
from ``PUBLIC_BASE_URL``, never from the request (as for emailed links, #336):
the ``Host`` header is the caller's to choose.
"""

from __future__ import annotations

import os
import re
from dataclasses import dataclass
from urllib.parse import urlsplit

import idna
from webauthn.helpers.cose import COSEAlgorithmIdentifier

import mailer
from dependencies import auth_config

DISABLED_VARIABLE = "PASSKEY_DISABLED_ALGORITHMS"

# In the order they are offered: post-quantum first. ES256 is last and is there
# because most password managers make nothing else. Never EdDSA. This list goes
# to the library on every call: its own default differs.
_ALGORITHMS = {
    "ML-DSA-65": COSEAlgorithmIdentifier.ML_DSA_65,
    "ML-DSA-87": COSEAlgorithmIdentifier.ML_DSA_87,
    "ML-DSA-44": COSEAlgorithmIdentifier.ML_DSA_44,
    "RS256": COSEAlgorithmIdentifier.RSASSA_PKCS1_v1_5_SHA_256,
    "ES256": COSEAlgorithmIdentifier.ECDSA_SHA_256,
}
_DEFAULT_PORTS = {"https": 443, "http": 80}
# A last label that is a number makes the host an IPv4 address for a browser,
# short forms such as `10.5` included.
_IPV4_RE = re.compile(r"(^|\.)(\d+|0x[0-9a-f]*)\.?$")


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


# After the import of `dependencies`, which reads backend/.env. A name that
# can't be used stops the start here.
allowed_algorithms()
