"""Startup lines go through the app's formatter, not alembic.ini's (#284)."""
import logging


def test_migrations_leave_the_root_logger_alone(_server):
    # The session fixture already ran the lifespan, migrations included.
    # alembic.ini's fileConfig would have hung its `generic` handler on root
    # (pytest's own capture handlers are there too, hence the format check).
    formats = [h.formatter and h.formatter._fmt for h in logging.getLogger().handlers]
    assert "%(levelname)-5.5s [%(name)s] %(message)s" not in formats
    alembic = logging.getLogger("alembic")
    assert alembic.handlers and not alembic.propagate
