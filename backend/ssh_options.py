"""The SSH options a host may carry (#618): ONE rule, used by the host's models,
the import and the `ssh_config` file.

The file is read by `ssh` on the computer of whoever downloads it, and an
`ssh_config` can run commands (`ProxyCommand`, `Match exec`, `Include`…). So
this is a closed list and every value is matched whole, against ASCII classes:
never `\\d`, `\\w` or `splitlines()`, which take more than they seem to. What
doesn't fit is refused, never repaired or quoted.

An error names the line and, at most, the option: never the text, because a
private key will be pasted here by mistake one day."""

import re
from collections import Counter
from typing import Optional

from api_errors import invalid

SSH_OPTIONS_MAX = 1024
SSH_OPTION_NAMES = ("User", "Port", "IdentityFile", "IdentitiesOnly", "ProxyJump")

_NAMES = {name.lower(): name for name in SSH_OPTION_NAMES}
# How many times an option may appear, when it isn't once.
_REPEATABLE = {"IdentityFile": 5}
_USER_MAX = 128
_HOPS_MAX = 5

_LINE = re.compile(r"([A-Za-z]{1,32})[ \t]+([^ \t].*)")
_PLAIN_NAME = r"[A-Za-z0-9_][A-Za-z0-9._-]*"
_USER = re.compile(rf"{_PLAIN_NAME}(?:[@\\]{_PLAIN_NAME})?")
_PORT = re.compile(r"[1-9][0-9]{0,4}")
_IDENTITY_FILE = re.compile(r"(?:~/|/(?!/))[A-Za-z0-9._~/-]+")
# No `DOMAIN\name` here: `ssh` puts a jump host in a command of its own.
_HOP = re.compile(rf"(?:{_PLAIN_NAME}@)?[A-Za-z0-9._][A-Za-z0-9._-]*(?::([0-9]+))?")


def _is_port(value: str) -> bool:
    return _PORT.fullmatch(value) is not None and int(value) <= 65535


def _is_jump(value: str) -> bool:
    hops = value.split(",")
    if len(hops) > _HOPS_MAX:
        return False
    found = [_HOP.fullmatch(hop) for hop in hops]
    return all(m is not None and (m[1] is None or _is_port(m[1])) for m in found)


def _value(option: str, value: str) -> Optional[str]:
    """`value` as it is stored, or None when `option` doesn't take it."""
    if option == "IdentitiesOnly":
        return value.lower() if value.lower() in ("yes", "no") else None
    ok = {
        "User": lambda v: len(v) <= _USER_MAX and _USER.fullmatch(v) is not None,
        "Port": _is_port,
        "IdentityFile": lambda v: _IDENTITY_FILE.fullmatch(v) is not None,
        "ProxyJump": _is_jump,
    }[option](value)
    return value if ok else None


def _lines(text: str) -> list[tuple[int, str]]:
    """The lines that aren't blank, each with its number as typed."""
    found = [(n, line.strip(" \t")) for n, line in enumerate(text.replace("\r\n", "\n").split("\n"), 1)]
    return [(n, line) for n, line in found if line]


def _check(number: int, line: str, seen: Counter) -> str:
    """One line in its stored form. `seen` counts the options accepted so far."""
    m = _LINE.fullmatch(line)
    if m is None:
        raise invalid("ssh_option_malformed", line=number)
    option = _NAMES.get(m[1].lower())
    if option is None:
        # A text, not a list: pydantic would print the list as Python does.
        allowed = ", ".join(SSH_OPTION_NAMES)
        raise invalid("ssh_option_not_allowed", line=number, option=m[1], allowed=allowed)
    if seen[option] >= _REPEATABLE.get(option, 1):
        raise invalid("ssh_option_repeated", line=number, option=option)
    value = _value(option, m[2])
    if value is None:
        raise invalid("ssh_option_value_invalid", line=number, option=option)
    seen[option] += 1
    return f"{option} {value}"


def normalize_ssh_options(text: Optional[str]) -> Optional[str]:
    """`text` as it is stored: one `Option value` per line, no blank line, no
    newline at the end. None when nothing is left."""
    if text is None:
        return None
    if len(text) > SSH_OPTIONS_MAX:
        raise invalid("ssh_options_too_long", max=SSH_OPTIONS_MAX)
    seen: Counter = Counter()
    return "\n".join(_check(n, line, seen) for n, line in _lines(text)) or None


def safe_ssh_option_lines(stored: Optional[str]) -> tuple[list[str], bool]:
    """The stored lines that pass, checked again before they go in a file, and
    whether any was left out: a row may have been changed outside the app."""
    safe: list[str] = []
    left_out = False
    seen: Counter = Counter()
    for n, line in _lines(stored or ""):
        try:
            safe.append(_check(n, line, seen))
        except ValueError:
            left_out = True
    return safe, left_out
