# Contributing

Thanks for wanting to help. IPMaze is a small project maintained in spare
time; these few rules keep it that way.

Everyone taking part — issues, pull requests, discussions, reviews — follows
the [code of conduct](CODE_OF_CONDUCT.md).

## Before writing code

**Open an issue first** — a [bug report or a feature request](https://github.com/amaze-labs/IPMaze/issues/new/choose) —
and wait for an answer before a large change. It saves you work if the idea
doesn't fit, or fits differently. A typo or an obvious one-line fix can go
straight to a pull request.

When you start on an issue, assign it to yourself so nobody does the same
work twice. One already assigned to someone else is theirs: ask in it before
you start.

A question ("how do I…?", "is this expected?") is not an issue either: ask it
in [Discussions](https://github.com/amaze-labs/IPMaze/discussions/categories/q-a).
Security problems are not issues: see [SECURITY.md](SECURITY.md).

## Keep it anonymous

Issues and pull requests are public. Never paste anything from a real network
— hostnames, site names, addresses, MACs, device names — in the text, the
logs, the tests or the screenshots. Invent neutral ones (`sw-core`, `site-a`,
`10.20.0.0/24`). Screenshots are best taken from the
[demo workspace](docs/demo-workspace.json).

## Making the change

Set-up, tests, migrations and the project layout are in
[docs/development.md](docs/development.md). Before opening the pull request:

- the backend tests pass (`uv run pytest`) and `uv run alembic check` finds
  nothing to migrate;
- the frontend type-checks and builds (`npm run typecheck`, `npm run build`),
  and you have looked at the change in the browser, in both themes and at
  phone width;
- the docs say what changed: a new environment variable goes in
  [docs/configuration.md](docs/configuration.md) and in both `.env.example`;
- the [demo workspace](docs/demo-workspace.json) shows it: a new or changed
  structure or feature gets an example there, one for each case that behaves
  differently, so the demo stays a complete workspace to test everything
  with. Import the demo into an empty workspace of an account named `demo`
  (import replaces everything there), add the example in the app, export it
  and replace the file. Don't rename or remove rows: the README screenshots
  come from it. Then run `uv run python -m tests.small_demo` in `backend/`: it
  cuts the [small demo](docs/demo-workspace-small.json) out of the new file.
  `backend/tests/test_demo_workspace.py` fails when something has no example,
  or the small demo is stale;
- new UI text is in the English catalog, not in the component
  ([frontend/src/i18n/README.md](frontend/src/i18n/README.md)). Translating it
  into the other languages is welcome but not required: a missing string
  shows in English.

## Translations

The interface is in English, Italian, German, French, Spanish, Brazilian
Portuguese, Simplified Chinese, Japanese and Russian. Fixing or completing a
language is a change to its files in
`frontend/src/i18n/locales/<language>/`; adding a language is described in
[frontend/src/i18n/README.md](frontend/src/i18n/README.md), with the glossary
every language follows. The *Verify frontend* job reports how much of each
language is translated.

The design rules and the reasons behind them are in [`CLAUDE.md`](CLAUDE.md)
(what applies everywhere) and in [`frontend/`](frontend/CLAUDE.md),
[`backend/`](backend/CLAUDE.md) and [`integrations/CLAUDE.md`](integrations/CLAUDE.md)
— worth a read before touching an area.

## Commits and pull requests

Changes reach `main` through a pull request, not a direct push. The checks run
on it, for the parts it touches; it can be merged once *Ready to merge* is
green. They run again on `main` after the merge. The change ships with the
next release, which a maintainer starts by hand.

Commit messages and pull request titles follow
[Conventional Commits](https://www.conventionalcommits.org/): `fix: …`,
`feat: …`, `docs: …`, `refactor: …`, `test: …`, `ci: …`, `chore: …`. The type
is not decoration: the next release computes its number from the type of every
commit since the previous one.

- `feat:` — something a user can now do or see that they couldn't before
  (minor version);
- `type!:` — a breaking change (major version);
- anything else — a fix, a tweak, docs, tests (patch version).

One concern per commit. Each one references the issue (`Refs #12`), and the
pull request's description closes it (`Closes #12`), so the merge does: a closed
issue is fixed in the next version, which may not be out yet. A fix to an open
pull request is a new commit on its branch that references the pull request
instead (`Refs #34`).

Push the new branch before its first commit, still empty: GitHub doesn't show in
the issue the commits that arrive in the push that creates the branch.

## Licensing

The project is under the [GNU Affero General Public License v3.0 or later](LICENSE).
By opening a pull request you agree that your contribution is licensed under
those same terms — there is no CLA and no copyright assignment.

Third-party components the images ship are listed in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). Before adding a runtime
dependency, a font or a bundled tool, check its licence is AGPLv3-compatible,
and add it there when it is a direct dependency or brings a licence the file
doesn't list yet.
