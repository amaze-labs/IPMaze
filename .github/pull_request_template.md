<!--
Title as a Conventional Commit: feat: … / fix: … / docs: … (it decides the release number).
Pull requests are public: no real hostnames, site names, addresses or MACs. See CONTRIBUTING.md.
-->

## What and why

<!-- What changes for someone running IPMaze, and why. -->

Closes #

## How it was tested

<!-- Commands run, what you checked by hand in the browser or against the API. -->

## Checklist

- [ ] Backend touched → `uv run pytest` passes and `uv run alembic check` finds nothing to migrate
- [ ] UI touched → `npm run typecheck` and `npm run build` pass; looked at it in both themes and at phone width
- [ ] New UI text is in the English catalog (`frontend/src/i18n/locales/en/`), not in the component
- [ ] New or changed structure or feature → an example of it in `docs/demo-workspace.json`
- [ ] Docs updated (a new environment variable in `docs/configuration.md` and both `.env.example`)
