# Development

How to propose a change — issue first, commit types, what to check — is in
[CONTRIBUTING.md](../CONTRIBUTING.md).

- [Running from source](#running-from-source)
- [Tests and checks](#tests-and-checks)
- [Dependencies](#dependencies)
- [Database migrations](#database-migrations)
- [Project layout](#project-layout)
- [Commits and releases](#commits-and-releases)

## Running from source

Requirements: [uv](https://docs.astral.sh/uv/) (it installs Python 3.11+ if
needed) and Node.js 22.12+ or 20.19+ (Vite 8 won't run on older ones).

```bash
# Backend — terminal 1
cd backend
uv sync
cp .env.example .env          # then fill SECRET_KEY: openssl rand -hex 32
uv run fastapi dev main.py    # http://localhost:8000, reloads on change

# Frontend — terminal 2
cd frontend
./start-dev.sh                # npm install on first run, then Vite on http://localhost:5173
```

Open <http://localhost:5173>; Vite forwards `/api` to the backend.
`backend/.env.example` is the template for development, the root
`.env.example` the one for Docker Compose — keep the two in step when adding
a variable.

Start from a clean database with `rm backend/database.db` and a restart: the
schema is recreated by the migrations. To have something to look at, import
[`docs/demo-workspace.json`](demo-workspace.json) from *Manage workspace → Backup*.

## Tests and checks

```bash
cd backend
uv sync --group dev
uv run pytest                 # runs the real migration chain on a temporary SQLite
uv run pytest -n auto         # the same, one process per CPU core
uv run alembic check          # models.py and the migrations agree

cd frontend
npm run typecheck
npm run build                 # also checks that accent colours stay themeable
```

There is no frontend test runner yet: after a UI change, look at it in the
browser, in both themes and at phone width.

Each integration has its own tests — see its README.

## Dependencies

The backend's `uv.lock` never takes a release younger than **7 days**
(`exclude-newer` in `backend/pyproject.toml`; Dependabot waits as long): most
hijacked or malicious uploads are caught and yanked within that window. CI
installs with `uv sync --locked`, so a `pyproject.toml` change without its
lock fails, and audits the locked production dependencies with `pip-audit`
on every backend change and every Monday.

For an urgent security fix, lift the cooldown for that one package only and
say so in the commit:

```bash
cd backend
uv lock --upgrade-package <pkg> --exclude-newer-package "<pkg>=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
```

## Database migrations

The schema is defined in `backend/models.py`; Alembic migrations in
`backend/alembic/versions/` are applied automatically at start-up. After
changing a model, generate the migration against a freshly migrated scratch
database and review it:

```bash
cd backend
export DATABASE_FILE=/tmp/scratch.db SECRET_KEY=$(openssl rand -hex 32)
uv run alembic upgrade head
uv run alembic revision --autogenerate -m "describe the change"
# review the new file, then apply it and compare again
uv run alembic upgrade head
uv run alembic check          # must say "No new upgrade operations detected"
unset DATABASE_FILE SECRET_KEY
```

SQLite can't alter a table in place, so migrations run in batch mode and
rebuild the table: that is expected. Name foreign keys
`fk_<table>_<column>_<referenced table>`.

## Project layout

```
backend/           FastAPI app
  main.py          app, middleware, migrations at start-up, serves the web app
  dependencies.py  database, authentication, settings
  models.py        tables and API schemas
  routers/         one module per resource
  alembic/         migrations
  tests/
frontend/src/      React app (Vite, TypeScript, HeroUI, TanStack Query)
  api/             API client and schemas
  pages/           one file per route
  components/      by area, plus common/ and ui/ building blocks
  lib/             logic shared between pages
integrations/      optional sidecars, one folder each, own image and README
deploy/            deployment examples
docs/              this documentation, screenshots, the demo workspace
```

The design rules and the reasons behind them are recorded in detail in
`CLAUDE.md` at the root (what applies everywhere) and in `frontend/`,
`backend/` and `integrations/CLAUDE.md`.

## Commits and releases

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/),
and the type decides the next version: `feat:` raises the minor number,
`type!:` the major one, anything else (`fix:`, `docs:`, `chore:`, …) the
patch. Pull request titles are checked for the same format.

**A release is started by hand**: *Actions → Release → Run workflow*, on `main`
(`.github/workflows/release.yml`). A merge publishes nothing. The release takes
everything merged since the previous one: the version is computed from the
commits since the last tag, one after the other, so it can skip numbers (from
1.2.3, two `feat:` and a `fix:` make 1.4.1). The five images are published to
GHCR under that version and `latest`:

```
ghcr.io/amaze-labs/ipmaze
ghcr.io/amaze-labs/ipmaze-speedtest
ghcr.io/amaze-labs/ipmaze-position
ghcr.io/amaze-labs/ipmaze-scanner
ghcr.io/amaze-labs/ipmaze-mazedns
```

An image whose files didn't change is retagged rather than rebuilt, so all
five always share a version. The git tag (`1.2.3`, no `v`) is pushed last,
once every image is out.

The release runs no test itself: it refuses a commit of `main` whose *Checks*
have not passed, or are still running. When no image changed since the previous
release (only docs or workflows did), it says so and publishes nothing. A failed
release can be run again until a newer one is out; after that it is refused.

The GitHub Release that follows lists the commits and the images, and
carries the CycloneDX SBOMs of the API's Python dependencies and of the web
app's npm ones, as locked.

Other workflows:

- **`checks.yml`** runs on every pull request the checks of the parts it
  touches, and ends in one check, *Ready to merge*. It runs again on every push
  to `main`, over everything that changed since the last release: two pull
  requests can each be green and still break together. Which path starts what
  is in `.github/what-to-check.json`.
  After the checks, a pull request that changes an image shows a *Preview images*
  job that waits for a maintainer: approved (*Review deployments*), it publishes
  every image, the integrations' too, as it would be once merged and all under
  one tag, `pr-<number>-<commit>`, to try on a test instance. It blocks nothing,
  moves no other tag and is never offered on a fork's pull request. A test
  database it migrates may not start again with the released version if the pull
  request is dropped.
  For work that has no pull request yet, start it by hand on the branch:
  *Actions > Checks > Run workflow*, or `gh workflow run checks.yml --ref
  <branch>`. It checks what the branch changed since it left `main`, then
  publishes the same images with no approval to wait for, of the branch as it
  is, tagged `branch-<name>-<commit>`. It needs the branch to have this
  workflow: merge `main` into an older one. An image published for the first
  time may start out private: its package has to be made public before others
  can pull it.
- **`verify-*`** are those checks: the backend tests, migration check, lock
  check and dependency audit (also weekly), an API contract run (Schemathesis checking
  the API against its own `/openapi.json`, with the same requests every time;
  locally `.github/api-contract/run.sh`), a secret scan of the whole history
  (`verify-secrets`, on every change: a finding that is not a secret goes in
  `.gitleaksignore` by its fingerprint), frontend typecheck and build, the
  app's image built and started (`verify-image`; locally
  `.github/scripts/smoke-test-image.sh`), each integration's tests plus an
  image build and a start-up smoke test. They publish nothing.
- **`rehearse-release.yml`** runs on a pull request that changes the
  workflows: it lints them and tries the release's build, publish and retag
  steps on a registry that lives as long as the job.
- **`fuzz-api.yml`** sends random requests to the API every night. It blocks
  nothing; when it finds something it opens an issue.

Every image is built for `linux/amd64` and `linux/arm64`, each on a GitHub-hosted
runner of that architecture. Every workflow runs on GitHub-hosted runners.
