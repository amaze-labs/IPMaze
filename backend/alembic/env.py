# Alembic environment for IPMaze.
#
# Workflow:
#   1) Change the models in models.py
#   2) uv run alembic revision --autogenerate -m "<message>"
#   3) Review the generated migration in alembic/versions/
#   4) uv run alembic upgrade head  (or restart the app: it does it at startup)
#
# render_as_batch depends on the dialect (see below):
#   - SQLite  -> render_as_batch=True. SQLite can't ALTER COLUMN in place,
#     so Alembic rebuilds the table for every ALTER: that's expected.
#   - Postgres -> render_as_batch=False. Batch mode is useless on PG (it has
#     native ALTER TABLE) and makes autogenerate worse.

from logging.config import fileConfig

from alembic import context

# Reuse the app's own engine + SQLModel metadata so migrations always
# match the runtime configuration (DATABASE_FILE env, SQLite FK pragma,
# etc.) without duplicating it in alembic.ini.
from dependencies import engine
from migration_lock import LOCK_TIMEOUT, retry_on_lock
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
# The app sets `configure_logger` False (`main.py:_run_migrations`): its own
# logging already handles `alembic`, and the ini's root handler would print
# every later line in a second format (#284). The CLI leaves it True.
if config.config_file_name is not None and config.attributes.get(
    "configure_logger", True
):
    fileConfig(config.config_file_name, disable_existing_loggers=False)

target_metadata = SQLModel.metadata

# Batch mode is required for SQLite (table-rebuild for every ALTER) but
# counterproductive on Postgres, which has native ALTER TABLE.
_render_as_batch = engine.dialect.name == "sqlite"

# Columns the models no longer have and the database keeps for ONE release, so
# that the version before still reads its rows during a rolling update (#610),
# each with the copy a CHECK freezes it with. `user.hide_personal_workspace` has
# none: it was a preference of the web app, no data hangs on it (#735). The next
# release drops them: its migration takes their names out of here.
_RETIRED_COLUMNS = {
    ("site", "public_subnet"), ("site", "public_subnet_was"),
    ("uplink", "public_address"), ("uplink", "public_address_was"),
    ("user", "hide_personal_workspace"),
}


def _include_object(obj, name, type_, reflected, compare_to) -> bool:
    return not (type_ == "column" and reflected and (obj.table.name, name) in _RETIRED_COLUMNS)


def run_migrations_offline() -> None:
    """Run migrations in 'offline' mode.

    This emits SQL to stdout instead of touching the DB. We still reuse
    the app engine's URL so a `--sql` dump matches the runtime target.
    """
    context.configure(
        url=str(engine.url),
        target_metadata=target_metadata,
        include_object=_include_object,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        # True only for SQLite — every ALTER goes through batch mode
        # (table-rebuild) because SQLite cannot ALTER COLUMN in place. On
        # Postgres batch mode is off (native ALTER TABLE).
        render_as_batch=_render_as_batch,
        compare_type=True,
        compare_server_default=True,
    )

    with context.begin_transaction():
        context.run_migrations()


def _sqlite_foreign_keys(connection, on: bool) -> None:
    # PRAGMA foreign_keys is a no-op inside a transaction, so it is issued
    # on its own and committed before the migrations' transaction begins.
    connection.exec_driver_sql(f"PRAGMA foreign_keys={'ON' if on else 'OFF'}")
    connection.commit()


def _upgrade(connection) -> None:
    """The whole upgrade, one transaction: it can be run again after a rollback."""
    context.configure(
        connection=connection,
        target_metadata=target_metadata,
        include_object=_include_object,
        # True solo su SQLite (vedi note in cima al file); su Postgres
        # è disattivato perché il batch mode non serve.
        render_as_batch=_render_as_batch,
        compare_type=True,
        compare_server_default=True,
        # The whole upgrade is one transaction, on SQLite too, whose
        # DDL is transactional (#546): a process killed halfway
        # left tables changed and the version not moved, and the
        # next start failed on them ("table already exists").
        transactional_ddl=True,
    )

    with context.begin_transaction():
        # pysqlite opens a transaction before an INSERT or an UPDATE,
        # never before DDL: open it ourselves.
        if engine.dialect.name == "sqlite":
            connection.exec_driver_sql("BEGIN IMMEDIATE")
        else:
            connection.exec_driver_sql(f"SET LOCAL lock_timeout = '{LOCK_TIMEOUT}'")
        context.run_migrations()


def run_migrations_online() -> None:
    """Run migrations in 'online' mode against the app's own engine."""
    with engine.connect() as connection:
        # The app engine turns SQLite foreign keys ON for every connection
        # (dependencies.py). A batch migration that has to rebuild a table
        # (alter_column, a new constraint…) copies it, DROPs the original and
        # renames the copy — and with foreign keys on, that DROP runs every
        # ON DELETE CASCADE / SET NULL pointing at it: rebuilding `site`
        # wiped every network, appliance and site VPN. Off for the
        # migrations, back on before the pooled connection goes back to the
        # app. Pinned by tests/test_migrations_keep_rows.py.
        if engine.dialect.name == "sqlite":
            _sqlite_foreign_keys(connection, False)
        try:
            if engine.dialect.name == "sqlite":
                _upgrade(connection)
            else:
                retry_on_lock(lambda: _upgrade(connection))
        finally:
            if engine.dialect.name == "sqlite":
                _sqlite_foreign_keys(connection, True)


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
