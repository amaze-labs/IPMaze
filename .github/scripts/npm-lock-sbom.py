#!/usr/bin/env python3
"""CycloneDX 1.5 SBOM of a package-lock.json (v2/v3), runtime dependencies
only (#416).

Read straight from the lock, standard library only: `npm sbom` refuses a
tree with an unmet peer range (Excalidraw's @radix-ui pins ask React <= 18,
the app runs 19) and a third-party generator would be one more thing to
download and trust in the release job. Each component is what the lock
pins: name, version, purl, the registry tarball and its integrity hash.

Usage: npm-lock-sbom.py <package-lock.json> <output.json>
"""

from __future__ import annotations

import base64
import datetime as dt
import json
import sys
import uuid
from urllib.parse import quote

_ALGORITHMS = {"sha512": "SHA-512", "sha384": "SHA-384", "sha256": "SHA-256", "sha1": "SHA-1"}


def _purl(name: str, version: str) -> str:
    return f"pkg:npm/{quote(name, safe='/')}@{quote(version, safe='')}"


def _hashes(integrity: str | None) -> list[dict]:
    out = []
    for item in (integrity or "").split():
        algo, _, digest = item.partition("-")
        if algo in _ALGORITHMS and digest:
            try:
                out.append({"alg": _ALGORITHMS[algo], "content": base64.b64decode(digest).hex()})
            except ValueError:
                pass
    return out


def build(lock: dict) -> dict:
    packages = lock.get("packages")
    if not isinstance(packages, dict):
        raise SystemExit("package-lock.json v2 or later required (no `packages` map)")
    root = packages.get("", {})
    components: dict[tuple[str, str], dict] = {}
    for path, entry in packages.items():
        if not path or entry.get("dev") or entry.get("link") or "version" not in entry:
            continue
        name = entry.get("name") or path.rsplit("node_modules/", 1)[-1]
        version = entry["version"]
        component = {
            "type": "library",
            "bom-ref": _purl(name, version),
            "name": name,
            "version": version,
            "purl": _purl(name, version),
        }
        hashes = _hashes(entry.get("integrity"))
        if hashes:
            component["hashes"] = hashes
        if isinstance(entry.get("license"), str):
            component["licenses"] = [{"license": {"name": entry["license"]}}]
        if entry.get("resolved"):
            component["externalReferences"] = [{"type": "distribution", "url": entry["resolved"]}]
        components.setdefault((name, version), component)
    return {
        "bomFormat": "CycloneDX",
        "specVersion": "1.5",
        "serialNumber": f"urn:uuid:{uuid.uuid4()}",
        "version": 1,
        "metadata": {
            "timestamp": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "component": {
                "type": "application",
                "name": lock.get("name") or root.get("name") or "app",
                "version": lock.get("version") or root.get("version") or "0.0.0",
            },
        },
        "components": [components[k] for k in sorted(components)],
    }


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        print(__doc__.strip().splitlines()[-1], file=sys.stderr)
        return 2
    with open(argv[1], encoding="utf-8") as fh:
        bom = build(json.load(fh))
    with open(argv[2], "w", encoding="utf-8") as fh:
        json.dump(bom, fh, indent=2)
        fh.write("\n")
    print(f"{argv[2]}: {len(bom['components'])} components")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
