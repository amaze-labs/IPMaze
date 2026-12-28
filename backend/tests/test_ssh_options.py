"""The closed list of SSH options (#618), `ssh_options.py`."""

import pytest
from pydantic_core import PydanticCustomError

from ssh_options import SSH_OPTION_NAMES, SSH_OPTIONS_MAX, normalize_ssh_options, safe_ssh_option_lines


def refused(text: str) -> tuple[str, dict]:
    with pytest.raises(PydanticCustomError) as e:
        normalize_ssh_options(text)
    return e.value.type, e.value.context


@pytest.mark.parametrize("text, stored", [
    ("User pi", "User pi"),
    ("User _svc.backup-01", "User _svc.backup-01"),
    ("User alice@corp.example", "User alice@corp.example"),
    ("User CORP\\alice", "User CORP\\alice"),
    ("User " + "a" * 128, "User " + "a" * 128),
    ("port 2222", "Port 2222"),
    ("Port 1", "Port 1"),
    ("Port 65535", "Port 65535"),
    ("IDENTITIESONLY Yes", "IdentitiesOnly yes"),
    ("identitiesonly no", "IdentitiesOnly no"),
    ("IdentityFile ~/.ssh/id_ed25519", "IdentityFile ~/.ssh/id_ed25519"),
    ("IdentityFile /etc/keys/srv-01.key", "IdentityFile /etc/keys/srv-01.key"),
    ("\n".join(f"IdentityFile ~/k{i}" for i in range(5)), "\n".join(f"IdentityFile ~/k{i}" for i in range(5))),
    ("ProxyJump bastion", "ProxyJump bastion"),
    ("ProxyJump 10.20.0.5", "ProxyJump 10.20.0.5"),
    ("ProxyJump alice@bastion:2222,gw.example", "ProxyJump alice@bastion:2222,gw.example"),
    ("ProxyJump a,b,c,d,e", "ProxyJump a,b,c,d,e"),
    ("User \t  pi", "User pi"),
    ("  User pi\r\n\r\n\tPort 22\r\n", "User pi\nPort 22"),
    ("", None),
    (" \n ", None),
    (None, None),
])
def test_accepted_and_normalised(text, stored):
    assert normalize_ssh_options(text) == stored
    # What is stored is accepted again as it is: a backup restores.
    assert normalize_ssh_options(stored) == stored


@pytest.mark.parametrize("name", [
    "ProxyCommand", "LocalCommand", "PermitLocalCommand", "KnownHostsCommand",
    "Match", "Include", "Host", "ForwardAgent",
])
def test_an_option_outside_the_list(name):
    for typed in (name, name.lower()):
        assert refused(f"User pi\n\n{typed} x") == (
            "ssh_option_not_allowed", {"line": 3, "option": typed, "allowed": ", ".join(SSH_OPTION_NAMES)},
        )


@pytest.mark.parametrize("line", [
    "User=pi", "User", "# note", "ProxyCommand",
    # A name that can't be an option's is not repeated: it may be a secret.
    "a" * 33 + " x", "s3cret x", "pass-word x", "Usér x", "-----BEGIN OPENSSH PRIVATE KEY-----",
])
def test_a_line_that_is_not_an_option_and_a_value(line):
    assert refused(f"\nPort 22\n{line}") == ("ssh_option_malformed", {"line": 3})


@pytest.mark.parametrize("option, value", [
    ("User", '"pi"'), ("User", "-oProxyCommand"), ("User", "a@b@c"), ("User", "a@b\\c"),
    ("User", "@a"), ("User", "a@"), ("User", "a\\"), ("User", "\\a"), ("User", "a@-b"), ("User", "пи"),
    ("User", "a b"), ("User", "a" * 129), ("User", "%u"), ("User", "$USER"),
    ("Port", "0"), ("Port", "65536"), ("Port", "22x"), ("Port", "٢٢"), ("Port", "-1"), ("Port", "22 23"),
    ("IdentityFile", "id_rsa"), ("IdentityFile", "//host/x"), ("IdentityFile", "~bob/x"),
    ("IdentityFile", "~/a b"), ("IdentityFile", "~/%h"), ("IdentityFile", "~/$X"), ("IdentityFile", "~/"),
    ("IdentityFile", "/"), ("IdentityFile", "~/`id`"),
    ("ProxyJump", "-x"), ("ProxyJump", "a@-x"), ("ProxyJump", "a@b@c"), ("ProxyJump", "CORP\\alice@bastion"),
    ("ProxyJump", "a, b"), ("ProxyJump", "a:0"), ("ProxyJump", "a:65536"), ("ProxyJump", "a:"),
    ("ProxyJump", "a,,b"), ("ProxyJump", "a,"), ("ProxyJump", "a,b,c,d,e,f"), ("ProxyJump", "$(id)"),
    ("IdentitiesOnly", "maybe"), ("IdentitiesOnly", "yes no"),
])
def test_a_value_the_option_does_not_take(option, value):
    assert refused(f" \n{option} {value}") == ("ssh_option_value_invalid", {"line": 2, "option": option})


def test_repeated():
    assert refused("User pi\nPort 22\nuser root") == ("ssh_option_repeated", {"line": 3, "option": "User"})
    six = "\n".join(f"IdentityFile ~/k{i}" for i in range(6))
    assert refused(six) == ("ssh_option_repeated", {"line": 6, "option": "IdentityFile"})


def test_too_long():
    longest = "User pi" + " " * (SSH_OPTIONS_MAX - 7)
    assert normalize_ssh_options(longest) == "User pi"
    assert refused(longest + " ") == ("ssh_options_too_long", {"max": SSH_OPTIONS_MAX})


@pytest.mark.parametrize("char", ["\x00", "\x0b", "\x0c", "\x1c", "\x85", "\u2028", "\u2029", "\r"], ids=ascii)
def test_only_a_newline_ends_a_line(char):
    """What Python, or an editor, takes for a new line and `ssh` may too."""
    text = f"User pi{char}ProxyCommand x"
    assert refused(text) == ("ssh_option_value_invalid", {"line": 1, "option": "User"})
    assert safe_ssh_option_lines(text) == ([], True)


def test_the_lines_that_go_in_the_file():
    assert safe_ssh_option_lines("User pi\nProxyCommand x\nPort 22") == (["User pi", "Port 22"], True)
    assert safe_ssh_option_lines("User pi\nPort 22") == (["User pi", "Port 22"], False)
    assert safe_ssh_option_lines("User pi\nUser root") == (["User pi"], True)
    assert safe_ssh_option_lines(None) == ([], False)
