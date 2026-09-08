"""IPMaze ↔ Omada one-way sync sidecar.

Standalone integration (mirrors `integrations/speedtest/`): env-configured,
token-authenticated, one instance per IPMaze Site, its own Docker image. It
reads a single TP-Link Omada site through the official Omada Open API and
mirrors networks / devices / clients into IPMaze, tagging every mirrored row
with `external_source` so it never touches manually-created data.

Run `python -m omada_sync` to start the reconcile loop, or
`python -m omada_sync --check` to validate configuration and authenticate to
both Omada and IPMaze without writing anything.
"""

__version__ = "0.1.0"
