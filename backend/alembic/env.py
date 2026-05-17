# Alembic environment for IPMaze.
#
# Workflow:
#   1) Modifica i modelli in models.py
#   2) uv run alembic revision --autogenerate -m "<messaggio>"
#   3) Ispeziona la migration generata in alembic/versions/
#   4) uv run alembic upgrade head  (oppure riavvia l'app: lo fa allo startup)
#
# SQLite usa render_as_batch=True: Alembic ricrea le tabelle per
# ogni ALTER, è normale.

from logging.config import fileConfig

from alembic import context

# Reuse the app's own engine + SQLModel metadata so migrations always
# match the runtime configuration (DATABASE_FILE env, SQLite FK pragma,
# etc.) without duplicating it in alembic.ini.
from dependencies import engine
from sqlmodel import SQLModel
# Import every model module so each table is registered on
# SQLModel.metadata before autogenerate scans it. The wildcard import
# is intentional — autogenerate's diff is metadata-driven, so any model
# class not imported here is silently treated as "should be dropped".
from models import *  # noqa: F401,F403

# this is the Alembic Config object, which provides
# access to the values within the .ini file in use.
config = context.config

# Interpret the config file for Python logging.
# `disable_existing_loggers=False` is critical: the default (True) walks
# every existing logger and flips `.disabled = True` on anything not
# declared in alembic.ini, which would silently kill the app's `ipmaze*`
# loggers configured by `logging_config.configure_logging()` for the
# rest of the process lifetime — every access-log middleware call would
# silently produce nothing.
if config.config_file_name is not None:
    fileConfig(config.config_file_name, disable_existing_loggers=False)

target_metadata = SQLModel.metadata


def run_migrations_offline() -> None:
    """Run migrations in 'offline' mode.

    This emits SQL to stdout instead of touching the DB. We still reuse
    the app engine's URL so a `--sql` dump matches the runtime target.
    """
    context.configure(
        url=str(engine.url),
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        # MUST be true for SQLite — every ALTER goes through batch mode
        # (table-rebuild) because SQLite cannot ALTER COLUMN in place.
        render_as_batch=True,
        compare_type=True,
        compare_server_default=True,
    )

    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    """Run migrations in 'online' mode against the app's own engine."""
    with engine.connect() as connection:
        context.configure(
            connection=connection,
            target_metadata=target_metadata,
            # OBBLIGATORIO per SQLite (vedi note in cima al file).
            render_as_batch=True,
            compare_type=True,
            compare_server_default=True,
        )

        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
