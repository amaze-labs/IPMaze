"""IPMaze ↔ Omada one-way sync sidecar.

Standalone integration (mirrors the speedtest `agent/`): env-configured,
token-authenticated, one instance per IPMaze Site, its own Docker image. It
reads a single TP-Link Omada site through the official Omada Open API and
(eventually) mirrors networks / devices / clients into IPMaze, tagging every
mirrored row with `external_source` so it never touches manually-created data.

This package currently provides the scaffold + both API clients only. Run
`python -m omada_sync --check` to validate configuration and authenticate to
both Omada and IPMaze.
"""

__version__ = "0.1.0"
