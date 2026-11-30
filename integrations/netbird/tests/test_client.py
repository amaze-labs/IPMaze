"""The NetBird client never reads a missing body as an empty list (#449):
an empty or 204 answer to a list endpoint used to mean "zero peers", and the
next delete pass removed every host, member and route the sync owns."""
from __future__ import annotations

import unittest

import httpx

from netbird_sync.netbird_client import NetBirdClient, NetBirdError


def _client(handler) -> NetBirdClient:
    c = NetBirdClient("https://netbird.example.com", "nbtok")
    c._http = httpx.Client(
        base_url="https://netbird.example.com", transport=httpx.MockTransport(handler)
    )
    return c


class ListAnswers(unittest.TestCase):
    def test_an_empty_answer_to_a_list_is_an_error(self):
        for status, body in ((204, b""), (200, b"")):
            with self.subTest(status=status):
                c = _client(lambda req, s=status, b=body: httpx.Response(s, content=b))
                with self.assertRaises(NetBirdError):
                    c.fetch_peers({})
                with self.assertRaises(NetBirdError):
                    c.fetch_groups()

    def test_an_empty_json_list_is_an_empty_list(self):
        c = _client(lambda req: httpx.Response(200, json=[]))
        self.assertEqual(c.fetch_peers({}), [])
        self.assertEqual(c.fetch_networks(), [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
