"""The key ring for secrets stored in the database (secret_box.py)."""
import base64

import pytest

from secret_box import KeyRing, SecretBoxError, UnknownKey, is_encrypted, load_key_ring

KEY_A = base64.b64encode(b"a" * 32).decode()
KEY_B = base64.b64encode(b"b" * 32).decode()


def ring(raw: str) -> KeyRing:
    loaded = load_key_ring(raw)
    assert loaded is not None
    return loaded


def test_round_trip_and_length():
    box = ring(KEY_A)
    value = box.encrypt("A" * 32, b"u1")
    assert box.decrypt(value, b"u1") == "A" * 32
    assert len(value) == 92 and value.startswith(f"v1:{box.primary_id}:")
    assert is_encrypted(value) and not is_encrypted("A" * 32)


def test_every_encryption_differs():
    box = ring(KEY_A)
    assert box.encrypt("x", b"u1") != box.encrypt("x", b"u1")


def test_another_rows_value_does_not_open():
    box = ring(KEY_A)
    with pytest.raises(SecretBoxError):
        box.decrypt(box.encrypt("x", b"u1"), b"u2")


def test_a_changed_value_does_not_open():
    box = ring(KEY_A)
    head, payload = box.encrypt("x", b"u1").rsplit(":", 1)
    raw = bytearray(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    raw[-1] ^= 1
    changed = base64.urlsafe_b64encode(raw).decode().rstrip("=")
    for broken in (changed, "", "AAAA", "not base64!", payload[:-5]):
        with pytest.raises(SecretBoxError):
            box.decrypt(f"{head}:{broken}", b"u1")


def test_old_key_still_opens_and_new_key_encrypts():
    old = ring(KEY_A).encrypt("x", b"u")
    both = ring(f"{KEY_B},{KEY_A}")
    assert both.decrypt(old, b"u") == "x" and not both.is_current(old)
    assert both.is_current(both.encrypt("x", b"u"))
    assert not both.is_current("A" * 32)


def test_unknown_key_names_its_id():
    a = ring(KEY_A)
    with pytest.raises(UnknownKey) as e:
        ring(KEY_B).decrypt(a.encrypt("x", b"u"), b"u")
    assert e.value.key_id == a.primary_id and a.primary_id in str(e.value)


def test_spaces_newline_trailing_comma_are_fine():
    pasted = ring(f" {KEY_A} ,\n{KEY_B}, ")
    assert pasted.primary_id == ring(KEY_A).primary_id
    assert pasted.decrypt(ring(KEY_B).encrypt("x", b"u"), b"u") == "x"


def test_url_safe_and_unpadded_keys_are_the_same_key():
    key = b"\xff\xfe" * 16
    standard = base64.b64encode(key).decode()
    url_safe = base64.urlsafe_b64encode(key).decode().rstrip("=")
    assert standard != url_safe
    assert ring(standard).primary_id == ring(url_safe).primary_id


@pytest.mark.parametrize("raw", ["", "  ", " , ", None])
def test_nothing_set_is_no_key_ring(raw):
    assert load_key_ring(raw) is None


@pytest.mark.parametrize("bad", ["c2hvcnQ=", "c2hvcnQ*c2hvcnQ"])
def test_a_bad_key_is_refused_by_position_not_value(bad):
    with pytest.raises(SecretBoxError) as e:
        load_key_ring(f"{KEY_A},{bad}")
    assert "MFA_ENCRYPTION_KEYS" in str(e.value) and "2" in str(e.value)
    assert "c2hvcnQ" not in str(e.value)
    assert e.value.__cause__ is None and e.value.__context__ is None


def test_a_repeated_key_is_refused():
    with pytest.raises(SecretBoxError, match="twice"):
        load_key_ring(f"{KEY_A},{KEY_A}")
