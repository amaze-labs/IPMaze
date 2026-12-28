"""The closed list of SSH options (#618), `ssh_options.py`."""

import shlex
import shutil
import subprocess

import pytest
from pydantic_core import PydanticCustomError

from ssh_options import SSH_OPTION_NAMES, SSH_OPTIONS_MAX, normalize_ssh_options, safe_ssh_option_lines, ssh_connect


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


def test_a_stored_text_over_the_limit_is_not_used():
    """Each line is one an option takes, but no save would have stored the text."""
    longest = "IdentityFile /" + "a" * (SSH_OPTIONS_MAX - len("IdentityFile /"))
    assert safe_ssh_option_lines(longest) == ([longest], False)
    assert safe_ssh_option_lines(longest + "a") == ([], True)
    got = ssh_connect(longest + "a", ADDRESS)
    assert (got.command, got.url, got.unavailable) == (None, None, "options_invalid")


ADDRESS = "10.20.0.11"


@pytest.mark.parametrize("stored, address, command, url", [
    ("User pi", ADDRESS, "ssh pi@10.20.0.11", "ssh://pi@10.20.0.11"),
    ("Port 2222", ADDRESS, "ssh -p 2222 10.20.0.11", "ssh://10.20.0.11:2222"),
    ("Port 2222\nUser pi", ADDRESS, "ssh -p 2222 pi@10.20.0.11", "ssh://pi@10.20.0.11:2222"),
    ("User alice@corp.example", ADDRESS, "ssh alice@corp.example@10.20.0.11", None),
    ("ProxyJump bastion\nUser pi\nPort 2222\nIdentityFile ~/.ssh/lab", ADDRESS,
     "ssh -p 2222 -i ~/.ssh/lab -J bastion pi@10.20.0.11", None),
    ("IdentitiesOnly yes\nIdentityFile ~/.ssh/b\nIdentityFile /keys/a", ADDRESS,
     "ssh -i ~/.ssh/b -i /keys/a -o IdentitiesOnly=yes 10.20.0.11", None),
    ("IdentitiesOnly no", ADDRESS, "ssh -o IdentitiesOnly=no 10.20.0.11", None),
    ("ProxyJump alice@bastion:2200,jump-02", ADDRESS, "ssh -J alice@bastion:2200,jump-02 10.20.0.11", None),
    ("User pi", "2001:db8::11", "ssh pi@2001:db8::11", "ssh://pi@[2001:db8::11]"),
    ("Port 2222", "2001:db8::11", "ssh -p 2222 2001:db8::11", "ssh://[2001:db8::11]:2222"),
])
def test_the_command_and_the_link(stored, address, command, url):
    assert normalize_ssh_options(stored) == stored
    got = ssh_connect(stored, address)
    assert (got.command, got.url, got.unavailable) == (command, url, None)


@pytest.mark.parametrize("stored, address, reason", [
    (None, ADDRESS, "no_options"),
    ("", ADDRESS, "no_options"),
    (None, None, "no_options"),
    ("User pi", None, "no_address"),
    ("User pi\nProxyCommand x", None, "no_address"),
    ("User pi\nProxyCommand x", ADDRESS, "options_invalid"),
    ("User $(id)", ADDRESS, "options_invalid"),
    ("User pi;id", ADDRESS, "options_invalid"),
    ("User CORP\\alice", ADDRESS, "user_only_in_file"),
    ("Port 2222\nUser CORP\\alice", ADDRESS, "user_only_in_file"),
    ("User CORP\\alice", None, "no_address"),
    ("User CORP\\alice\nProxyCommand x", ADDRESS, "options_invalid"),
])
def test_no_command_says_why(stored, address, reason):
    """A line changed outside the app leaves no command at all: a shell would run it."""
    got = ssh_connect(stored, address)
    assert (got.command, got.url, got.unavailable) == (None, None, reason)


@pytest.mark.parametrize("user", [
    "pi", "_svc.backup-01", "alice@corp.example", "0day", "a" * 128,
])
@pytest.mark.parametrize("key", ["~/.ssh/id_ed25519", "/keys/~old/a-b_c.pem", "~/~x"])
@pytest.mark.parametrize("jump", ["bastion", "alice@bastion:2200,jump-02", "_gw.example"])
def test_the_shell_gives_the_values_back(user, key, jump):
    stored = f"User {user}\nPort 65535\nIdentityFile {key}\nIdentityFile /k\nIdentitiesOnly yes\nProxyJump {jump}"
    assert normalize_ssh_options(stored) == stored
    command = ssh_connect(stored, ADDRESS).command
    assert not set(command) & set("'\"\\")  # a quoted `~/` would not be the home
    assert shlex.split(command) == [
        "ssh", "-p", "65535", "-i", key, "-i", "/k", "-o", "IdentitiesOnly=yes", "-J", jump, f"{user}@{ADDRESS}",
    ]


@pytest.mark.skipif(shutil.which("ssh") is None, reason="ssh is not installed")
@pytest.mark.parametrize("user", ["pi", "alice@corp.example"])
@pytest.mark.parametrize("address", [ADDRESS, "2001:db8::11"])
def test_ssh_reads_the_command_as_meant(user, address):
    # `ssh -i` leaves out a file that isn't there, and the temporary folder may
    # have a space in its path: any file that always exists will do.
    key = "/bin/sh"
    stored = f"User {user}\nPort 2222\nIdentityFile {key}\nIdentitiesOnly yes\nProxyJump alice@bastion:2200"
    command = ssh_connect(stored, address).command
    out = subprocess.run(
        ["sh", "-c", command.replace("ssh ", "ssh -G -F /dev/null ", 1)],
        check=True, capture_output=True, text=True, timeout=30,
    ).stdout.splitlines()
    for line in (f"hostname {address}", f"user {user}", "port 2222", f"identityfile {key}",
                 "identitiesonly yes", "proxyjump alice@bastion:2200"):
        assert line in out
