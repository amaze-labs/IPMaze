# Third-party notices

IPMaze is distributed under the GNU Affero General Public License v3.0 or
later. Its images embed and redistribute the components below, each under its
own licence; none of them are covered by this project's licence. Versions are
not repeated here: each one is pinned in its lockfile
(`frontend/package-lock.json`, `backend/uv.lock`, `integrations/*/uv.lock`,
the speedtest agent's `Dockerfile`), except the scanner's `hwdata`, which is the
one of its Alpine release.

Every component is under a permissive licence (MIT, ISC, BSD-2-Clause,
BSD-3-Clause, Apache-2.0, 0BSD, Zlib, PSF-2.0, CC0-1.0, Unlicense), a weak
copyleft one (MPL-2.0, LGPL-3.0), the GPL version 2 or later (one data file) or,
for fonts, the SIL Open Font License 1.1 — all compatible with the AGPLv3.

## `ipmaze` image — the web app, shipped to the browser

Built by Vite into `static/` and served by the API.

### Fonts

| Font | Licence | Copyright | Where |
| --- | --- | --- | --- |
| Inter | OFL-1.1 | © 2016 The Inter Project Authors (https://github.com/rsms/inter) | UI text, via `@fontsource-variable/inter` |
| JetBrains Mono | OFL-1.1 | © 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono) | Addresses and identifiers, via `@fontsource-variable/jetbrains-mono` |
| Excalifont, Virgil | OFL-1.1 | © Excalidraw (https://github.com/excalidraw/virgil) | Infrastructure drawings |
| Cascadia Code | OFL-1.1 | © 2019 – present Microsoft Corporation, Reserved Font Name Cascadia Code | Infrastructure drawings |
| Liberation Sans | OFL-1.1 | © 2010 Google Corporation, © 2012 Red Hat, Inc. | Infrastructure drawings |
| Nunito, Lilita One, Assistant | OFL-1.1 | © their respective authors (Google Fonts) | Infrastructure drawings |
| Comic Shanns | MIT | © Shannon Miwa (https://github.com/shannpersand/comic-shanns) | Infrastructure drawings |

The drawing fonts are Excalidraw's own, copied from the
`@excalidraw/excalidraw` package by `frontend/scripts/copy-excalidraw-fonts.mjs`
and self-hosted under `/excalidraw/fonts/` (the CJK fallback, Xiaolai, is
left out). Under the OFL the fonts may be redistributed and embedded,
including in this image; they may not be sold on their own.

### Libraries

The direct dependencies of `frontend/package.json`:

| Package | Licence | Copyright |
| --- | --- | --- |
| `react`, `react-dom` | MIT | © Meta Platforms, Inc. and affiliates |
| `react-router-dom` | MIT | © React Training LLC, © Remix Software Inc. |
| `@heroui/react` | Apache-2.0 | © 2025 NextUI Inc. |
| `react-aria-components` (bundled through `@heroui/react`) | Apache-2.0 | © 2019 Adobe |
| `@tanstack/react-query`, `@tanstack/react-virtual` | MIT | © 2021 – present Tanner Linsley |
| `react-hook-form`, `@hookform/resolvers` | MIT | © 2019 – present Beier (Bill) Luo |
| `zod` | MIT | © 2025 Colin McDonnell |
| `i18next`, `react-i18next` | MIT | © 2011 – present i18next |
| `@excalidraw/excalidraw` | MIT | © 2020 Excalidraw |
| `react-markdown`, `remark-gfm` | MIT | © Espen Hovlandsdal, © Titus Wormer |
| `@codemirror/*`, `@lezer/highlight` | MIT | © 2018 – 2021 Marijn Haverbeke and others |
| `leaflet` | BSD-2-Clause | © 2010 – 2023 Volodymyr Agafonkin, © 2010 – 2011 CloudMade |
| `maplibre-gl` | BSD-3-Clause | © 2023 MapLibre contributors (and Mapbox for the code it forked) |
| `@maplibre/maplibre-gl-leaflet` | ISC | © 2021 MapLibre contributors |
| `recharts` | MIT | © 2015 – present recharts |
| `date-fns` | MIT | © 2021 Sasha Koss and Lesha Koss |
| `hash-wasm` | MIT | © 2020 Dani Biró |
| `qrcode.react` | ISC | © 2015 Paul O'Shannessy |
| `lucide-react` | ISC | © Lucide Icons and Contributors |
| GitHub's mark, from `@primer/octicons` | MIT | © GitHub Inc. |
| `react-colorful` | MIT | © 2020 – present Vlad Shilov |
| `tailwind-merge` | MIT | © 2021 Dany Castillo |
| `clsx` | MIT | © Luke Edwards |

Their own dependencies are bundled with them. Besides MIT, ISC, BSD and
Apache-2.0 they include `tslib` (0BSD), `pako` (MIT and Zlib),
`fractional-indexing` (CC0-1.0), `robust-predicates` (Unlicense) and
`dompurify` (MPL-2.0 or Apache-2.0, used here under Apache-2.0). Each
package's licence text is in its folder under `node_modules/`, and its
licence field in `frontend/package-lock.json`.

The maps use Leaflet directly, through a few bindings of our own
(`frontend/src/components/map/leaflet.tsx`), and not `react-leaflet`: that
package is under the Hippocratic License 2.1, whose conditions on use the
AGPL does not allow adding.

### Map data

The maps draw vector tiles fetched at runtime from
[OpenFreeMap](https://openfreemap.org), with map data © OpenStreetMap
contributors under the Open Database License
(https://www.openstreetmap.org/copyright), credited on every map that can be
explored. The tiles are not part of the image.

## `ipmaze` image — the API server

Installed into the image's Python environment from `backend/uv.lock`. The
direct dependencies of `backend/pyproject.toml`:

| Package | Licence | Copyright |
| --- | --- | --- |
| `fastapi` (with its `standard` extras: `uvicorn`, `httpx`, `jinja2`, …) | MIT | © 2018 Sebastián Ramírez |
| `sqlmodel` | MIT | © 2021 Sebastián Ramírez |
| `sqlalchemy` | MIT | © 2005 – present SQLAlchemy authors and contributors |
| `alembic` | MIT | © 2009 – present Michael Bayer |
| `pydantic` | MIT | © 2017 – present Pydantic Services Inc. and individual contributors |
| `passlib` | BSD | © 2008 – 2020 Assurance Technologies, LLC |
| `argon2-cffi` (the `passlib[argon2]` extra) | MIT | © 2015 Hynek Schlawack and the argon2-cffi contributors |
| `pyjwt` | MIT | © 2015 – 2022 José Padilla |
| `python-dotenv` | BSD-3-Clause | © 2014 Saurabh Kumar, © 2013 Ted Tieken, © 2013 Jacob Kaplan-Moss |
| `joserfc` | BSD-3-Clause | © 2023 Hsiaoming Yang |
| `psycopg`, `psycopg-binary` | LGPL-3.0 | © 2020 The Psycopg Team |
| `cryptography` | Apache-2.0 or BSD-3-Clause | © The Python Cryptographic Authority and individual contributors |
| `pyotp` | MIT | © 2011 – 2021 Mark Percival, Nathan Reynolds, Andrey Kislyuk |
| `webauthn` | BSD-3-Clause | © 2017 – 2021 Duo Security, Inc. |
| `prometheus-client` | Apache-2.0 and BSD-2-Clause | © 2015 The Prometheus Authors |

Among their dependencies: `starlette` and `uvicorn` (BSD-3-Clause), `certifi`
(MPL-2.0, the Mozilla CA bundle), `typing-extensions` (PSF-2.0),
`email-validator` (Unlicense), `dnspython` (ISC), and, with `webauthn`,
`pyopenssl` (Apache-2.0), `cbor2` (MIT), `pyasn1` and `pyasn1-modules`
(BSD-2-Clause). Each installed package's licence is in its `*.dist-info` folder
under `/opt/venv` in the image.

`psycopg` and `psycopg-binary` are LGPL-3.0: they are used unmodified, as
separate packages the Python interpreter loads, and can be replaced by any
other build of the same version; their source is at
https://github.com/psycopg/psycopg. `psycopg-binary` bundles `libpq`
(PostgreSQL licence) and its own libraries, with their notices inside the
wheel.

## Integration images

### `ipmaze-speedtest`

| Component | Licence | Copyright |
| --- | --- | --- |
| [`librespeed-cli`](https://github.com/librespeed/speedtest-cli) | LGPL-3.0 | © 2020 Maddie Zhan; LibreSpeed © 2016 – 2020 Federico Dossena |

Built unmodified from its source, at the tag `LIBRESPEED_VERSION` in
`integrations/speedtest/Dockerfile`, as a separate executable the agent runs.
Its licence is in the image at `/usr/share/licenses/librespeed-cli/LICENSE`.
The binary links its own Go modules (`urfave/cli`, `fatih/color`,
`google/uuid`, `golang.org/x/*`, …, under MIT, BSD and Apache-2.0); see its
`go.mod`. The agent itself uses only the Go standard library (BSD-3-Clause).

Ookla's `speedtest` CLI is **not** in the image: with `AGENT_ENGINE=ookla`
the agent downloads it from Ookla on the operator's machine, under Ookla's
own terms, accepted by the operator (see the agent's
[README](integrations/speedtest/README.md#two-engines)).

### `ipmaze-scanner`

| Component | Licence | Copyright |
| --- | --- | --- |
| [`hwdata`](https://github.com/vcrhonek/hwdata), the list of network card makers | GPL-2.0-or-later or XFree86-1.1, used here under GPL-2.0-or-later | © the hwdata authors; the list is the IEEE's public registry of prefixes |

From Alpine's `hwdata-net` package: `oui.txt`, cut to one line per prefix, is a
data file at `/usr/share/ipmaze-scanner/oui.txt` that the scanner reads. Its
licence is in the image at `/usr/share/licenses/hwdata/LICENSE`. The scanner
itself uses only the Go standard library (BSD-3-Clause).

### `ipmaze-mazedns`

Installed with `uv` from the integration's `uv.lock`, the versions it pins:

| Package | Licence | Copyright | Used by |
| --- | --- | --- | --- |
| `httpx` (with `httpcore`, `anyio`, `h11`, `idna`) | BSD-3-Clause (`anyio`, `h11`: MIT) | © 2019 Encode OSS Ltd. | MazeDNS |
| `certifi` | MPL-2.0 | © Kenneth Reitz | MazeDNS |

## Not redistributed by this repository

The base images referenced by the Dockerfiles — `node:26-alpine` (build only),
`python:3.15-slim-bookworm`, `python:3.15-slim`, `golang:1.27-alpine` (build
only) and `alpine:3.25` — are pulled at build time and are not part of this
repository. The published images contain their runtime layers (the Python
interpreter, under the PSF licence, and the Debian or Alpine system packages)
plus this project's files; consult those images for their own notices.
