"""IPMaze → MazeDNS one-way sync sidecar.

Standalone integration (mirrors `integrations/omada/`): env-configured,
token-authenticated, its own Docker image, never imported by the backend. It
reads the hosts and appliances recorded in IPMaze and publishes each as ONE
MazeDNS Local DNS record (`<name>.<MAZEDNS_DOMAIN>`), tagging every record it
writes with a `source` so it never touches a manual rewrite.

Run `python -m mazedns_sync` to start the reconcile loop, or
`python -m mazedns_sync --check` to validate configuration and authenticate to
both IPMaze and MazeDNS without writing anything.
"""

__version__ = "0.1.0"
