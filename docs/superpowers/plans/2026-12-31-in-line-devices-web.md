# In-line devices: the web app before the API

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:executing-plans to implement this plan task by task.

**Goal:** steps 2 and 3 of #749: the Cabling drawing and the new pages, working on the read shapes of the design before the API exists.

**Architecture:** every read gains an optional `path`, empty by default, so nothing changes on screen until the API sends one. The geometry of the patch panels is a module of its own, which knows neither hosts nor appliances: `cabling.ts` hands it boxes that draw themselves.

**Spec:** `docs/superpowers/specs/2026-12-31-in-line-devices-design.md`. Steps 4 to 7 get their own plan once #742 is merged.

## Global constraints

- Nothing here reaches `main` before the API does.
- A site with no path draws exactly as it does today, element by element.
- Cabling only: Logical, Path and Sheet don't change.
- No literal UI text; the nine languages are filled in before the pull request.
- There is no frontend test runner: `npm run typecheck`, plus the checks below on the demo workspace, run from a temporary folder outside the repository.

## Review focus

- Two patch panels reached by the same switches, and one reached both directly and through another: each is drawn once.
- A host with one cable through a panel and one that goes straight to the switch, or through another panel.
- Two switches connected through a patch panel: both are columns, so the cable stays in the channel and its label says the path.
- A 48-position panel with five in use must not make the drawing three times wider.
- Compact with several rows of switches: the ones that feed a panel go in the last row, right above it.

## Task 1: the shapes

**Files:** `frontend/src/api/schemas.ts`, `frontend/src/lib/inLine.ts`, `frontend/src/lib/infra/model.ts`.

**Produces:** `PathStep` (`{id, name, kind, position}`), `path: PathStep[]` on `OverviewPort`, on `Uplink` and on the host overview's interfaces; `InLineDevice` (`{id, name, kind, site_id, model, description, positions, poe_standard, used}`, `used` being the positions in use); `InfraModel.inLineById`; `HostLink.path`; `stepText(step)`, `pathText(steps)`.

- [x] Every new field defaults to empty, so an answer without it still parses.
- [x] Typecheck passes.

## Task 2: the drawing

**Files:** create `frontend/src/lib/infra/cablingPanels.ts`; modify `frontend/src/lib/infra/cabling.ts`, `frontend/src/i18n/locales/en/infrastructure.json`.

**Produces:** `panelParents` / `wayThrough` (which panels a cable is drawn through; every other step is a tag), `panelTree` (a panel and all that hangs from it), `drawTag`.

- [x] Baseline: every site of the demo, Compact and Wide, drawn by `main` and by the branch with no path: the same elements.
- [x] Office with the paths of the proposal: the drawing of frame 10.
- [x] The five cases of Review focus, each drawn and looked at in both layouts.
- [x] In every one of them: no two cables run on each other, no box covers another.
- [x] Commit.

## Task 3: the pages

**Files:** `frontend/src/pages/{InLineDevicesPage,InLineDeviceDetailsPage}.tsx`, `frontend/src/components/inLine/`, `frontend/src/api/endpoints/inLineDevices.ts`, `App.tsx`, `Sidebar.tsx`, `locales/en/inLine.json`.

- [x] List, form, page of one device and the warning before deleting, as in frames 1, 2, 3 and 8, in both themes and at phone width.
- [ ] The route and the menu entry are added only together with the API (step 5), so the branch can be merged with `main` at any time. The two reads then move from `NOT_FILLED` (`scripts/check-offline-fill.mjs`) to `src/lib/offlinePrefetch.ts`.
- [x] Commit.
