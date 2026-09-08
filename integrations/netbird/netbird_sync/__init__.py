"""IPMaze ↔ NetBird one-way sync sidecar.

Standalone integration (mirrors `integrations/omada/`): env-configured,
token-authenticated, its own Docker image. Unlike omada and the speedtest
agent it is **account-wide** — one container, no IPMAZE_SITE_ID — because a
NetBird account spans every physical location.

It reads a NetBird account through the official API and mirrors it into the
IPMaze overlay model: peers become overlay members (and Hosts, for servers),
and the subnets NetBird's routing peers advertise become overlay routes
placed at the Site they serve. Every row it writes carries `external_source`,
so manually-created IPMaze data is never touched.

Design: docs/superpowers/specs/2026-09-08-netbird-integration-design.md
"""

__all__ = ["__version__"]

__version__ = "0.1.0"
