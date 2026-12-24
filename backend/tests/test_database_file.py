"""A data folder the app can't write stops it with one line that says what to
do, not with SQLAlchemy's traceback (#646)."""
import logging
import os
import subprocess
import sys
from pathlib import Path

import pytest
from sqlalchemy import create_engine

import main

pytestmark = pytest.mark.skipif(os.geteuid() == 0, reason="root writes anywhere")

CHOWN = f"sudo chown -R {os.getuid()}:{os.getgid()} <host folder>"


@pytest.fixture
def folder(tmp_path):
    path = tmp_path / "data"
    path.mkdir()
    yield path
    path.chmod(0o755)


@pytest.fixture
def problem(folder, monkeypatch):
    def ask(file: Path | None = None) -> str | None:
        engine = create_engine(f"sqlite:///{file or folder / 'database.db'}")
        monkeypatch.setattr(main, "engine", engine)
        try:
            return main._database_file_problem()
        finally:
            engine.dispose()

    return ask


def test_the_app_stops_with_one_clear_line(folder):
    folder.chmod(0o555)
    run = subprocess.run(
        [sys.executable, "-m", "uvicorn", "main:app", "--port", "0"],
        cwd=Path(main.__file__).parent,
        env={**os.environ, "DATABASE_FILE": str(folder / "database.db")},
        capture_output=True,
        text=True,
        timeout=60,
    )
    output = run.stdout + run.stderr
    assert run.returncode != 0
    assert f"{folder} is not writable by uid {os.getuid()}" in output
    assert CHOWN in output
    assert "Traceback" not in output


def test_a_writable_folder_is_no_problem(problem, caplog):
    assert problem() is None
    assert not caplog.records


def test_a_folder_that_is_not_there(problem, folder):
    why = problem(folder / "gone" / "database.db")
    assert f"{folder / 'gone'} does not exist" in why
    assert "chown" not in why


def test_a_file_of_somebody_else(problem, folder):
    file = folder / "database.db"
    file.touch(mode=0o000)
    why = problem()
    assert f"{file} is not writable by uid {os.getuid()}" in why
    assert CHOWN in why


@pytest.mark.parametrize("locked", ["file", "folder"])
def test_a_database_it_can_only_read_is_said_and_starts(problem, folder, locked, monkeypatch, caplog):
    """SQLite opens it, then every save fails: a copy put back as root."""
    file = folder / "database.db"
    file.touch()
    blocked = file if locked == "file" else folder
    blocked.chmod(0o444 if locked == "file" else 0o555)
    monkeypatch.setattr(main.log, "propagate", True)
    with caplog.at_level(logging.ERROR, logger=main.log.name):
        assert problem() is None
    assert f"{blocked} is not writable by uid {os.getuid()}" in caplog.text
