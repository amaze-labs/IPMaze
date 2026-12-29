# Scan results in IPMaze Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the scanner sends IPMaze what answered; IPMaze shows how it differs from what is recorded, and a person confirms or ignores each difference.

**Architecture:** the last scan of a network is stored as it came, in tables that hang on the network. The comparison is one pure Python function, run when somebody reads; nothing it finds is stored. The scanner loses its inventory and comparison and makes one request. The pages read one endpoint, `GET /api/scans`, and every button uses a write route that exists.

**Tech Stack:** FastAPI + SQLModel + Alembic, React 19 + TanStack Query + HeroUI 3, Go standard library.

**Spec:** `docs/superpowers/specs/2026-12-29-scan-results-design.md`. The two tables of rules are in `docs/superpowers/specs/2026-12-29-network-scanner-design.md`, "Comparison".

## Global Constraints

- Branch `feat/network-scanner`, local: **no push, no PR, no comment on the issue, no new issue**. Every commit carries `Refs #595` and `Co-authored-by: Claude <noreply@anthropic.com>`.
- Follow `CLAUDE.md`, `backend/CLAUDE.md`, `frontend/CLAUDE.md`, `integrations/CLAUDE.md`.
- Everything in the repository in English, with invented data only: `10.20.0.0/24`, `site-a`, `nas-01`, MACs in `00:00:5E:00:53:xx`.
- Never scan a real network: only a throwaway Docker network. Stop every process and container you started.
- No route changes a record because of a scan. Findings, counts and `fix` are never stored.
- Limits, exactly: IPv4 `/20` to `/30`; 4,094 answers; 8 MACs an answer; 100 exclusions; `name` cut at 253, `vendor` at 100, never refused for their length.
- `stale_at` = `scanned_at` + the larger of 24 hours and two intervals. A scan older than the larger of 30 days and three intervals is not returned by any route. No interval known: 24 hours and 30 days.
- UI texts are i18next keys, in all ten languages by the end. The words on the screens are the ones quoted here.
- The approved screens can be rebuilt from `.superpowers/sdd/2026-12-29-network-scanner/mockup-c.patch` (a mock on main `962fa2c3`, invented data in the code). It shows the look; none of its code is to be kept as it is.
- Slow commands: run independent checks in parallel; the backend suite with `-n auto`.

## Review Focus

1. The host is registered while the page is open: the row disappears with no new scan, on the network page, `/found` and the Home (Tasks 3, 6).
2. Two scanners report the same network at the same moment, or the network is deleted meanwhile: one whole scan or a 404, never half of each (Task 1).
3. The subnet is edited after the scan: answers outside the new subnet are left out, never a 500 (Task 3).
4. A device in the pool is registered as Dynamic, then answers at another address: no finding (Tasks 2, 7).
5. The Scanner token tries every other route: nothing, not even how many networks there are (Task 1).

## Files

| File | Holds |
|---|---|
| `backend/models.py` | three tables, request and answer models, `Network.scan_ignores_pool` |
| `backend/scan_compare.py` | the pure comparison, no database |
| `backend/routers/_scan.py` | the inventory of the comparison, `fix`, what is ignored, the read model |
| `backend/routers/scans.py` | the report, the reads, the ignored devices |
| `backend/api_errors/scans.py` | the new codes |
| `integrations/scanner/client.go` | the report request (takes `client`, `newClient`, `detail` from `inventory.go`) |
| `frontend/src/api/endpoints/scans.ts` | the calls and `SCANS_KEY` |
| `frontend/src/lib/scanFinds.ts` | what a finding offers and how the form is filled in |
| `frontend/src/components/scan/` | `ScanFinds` (network page), `FindRows`, `UpdateAddressDialog`, `IgnoreDialog`, `IgnoredDialog`, `RegisterSeveral` |
| `frontend/src/pages/FoundPage.tsx` | `/found` |

---

### Task 1: The report, its tables and its permission

**Files:**
- Modify: `backend/models.py`, `backend/main.py`, `backend/token_limits.py`, `backend/token_writes.py`, `backend/routers/token_limits.py`, `backend/openapi_examples.py`, `backend/api_errors/__init__.py`
- Create: `backend/routers/scans.py`, `backend/api_errors/scans.py`, a migration
- Test: `backend/tests/test_scan_report.py`; in step: `test_status_codes.py`, `test_token_limits.py`, `test_token_writes.py`

**Interfaces — produces:**
- Tables `NetworkScan` (`network_id` primary key, `method`, `scanned_at`, `interval_seconds` nullable, `excluded` JSON list, `created_by_token_id` SET NULL), `NetworkScanAnswer` (`network_id` + `ip` the key, `macs` JSON `[{"mac", "vendor"}]`, `name`, `port`), `NetworkScanIgnore` (`id`, `network_id`, `mac`, `ip`, `note` `NAME_MAX`, `vendor`, `last_ip`, `last_seen_at`, `created_at`; a CHECK: exactly one of `mac`, `ip`; unique on `network_id, mac` and on `network_id, ip`), all CASCADE from the network, none in `OWNED_MODELS`. `Network.scan_ignores_pool` in `NetworkBase`, not null, server default `0`, in `NetworkUpdate.NOT_NULL`.
- `POST /api/sites/{site_id}/agent/scan`, body `ScanReport{subnet, method, interval_seconds?, excluded, answers}`, the interval 60 to 31,536,000, 204.
- `SCAN_METHODS = ("arp", "ping")`.
- Codes: `scan_network_not_found` 404, `scan_network_ambiguous` 409, `scan_subnet_size` 422, `scan_address_outside` 422, `scan_address_excluded` 422, `scan_address_twice` 422, `scan_mac_by_ping` 422, `scan_mac_missing` 422, `scan_port_by_arp` 422.
- Token area `scans` with `report` (written only), `findings` (read only), `ignored`; a new `WRITE_ONLY = frozenset({"scans.report"})`, dropped from `show` in `read_limits` and served as `readable: false` in the catalogue; the area has no create or delete switch (`NO_RECORDS = frozenset({"scans"})`, `records: false`). Purpose `scanner`: `Limits(areas={"scans"}, write={"scans.report"})`. Of the other purposes only `monitoring` gets `scans.findings` and `scans.ignored`; `agent` and `sync` keep exactly what they had.

- [ ] **Step 1: bring the branch up to date.** `git merge main` (one commit, `962fa2c3`), no rebase: the ledger names commits. Run `cd backend && uv sync --group dev --locked`.

- [ ] **Step 2: failing tests** in `test_scan_report.py`:

```python
REPORT = {"subnet": "10.20.0.0/24", "method": "arp", "interval_seconds": 3600, "excluded": ["10.20.0.200/29"], "answers": [
    {"ip": "10.20.0.57", "macs": [{"mac": "00:00:5E:00:53:57", "vendor": "Example Devices, Inc."}], "name": "printer-02.lan"}]}

def send(c, site, **over): return c.post(f"/api/sites/{site['id']}/agent/scan", json={**REPORT, **over})

def test_a_report_is_stored_and_replaced(api, rows): ...
    # 204 and an empty body; one scan, one answer; sent again with answers=[] -> one scan, no answer, scanned_at later
def test_the_network_is_found_at_the_site(api): ...
    # unknown subnet -> 404 scan_network_not_found; the same subnet at another site -> the site's own is written
def test_two_networks_with_the_subnet(api): ...
    # two rows written around the rule (as test_subnet_place does) -> 409 scan_network_ambiguous
@pytest.mark.parametrize("over, code", [
    ({"answers": [{"ip": "10.30.0.1", "macs": [{"mac": "00:00:5E:00:53:01"}]}]}, "scan_address_outside"),
    ({"answers": [{"ip": "10.20.0.201", "macs": [{"mac": "00:00:5E:00:53:01"}]}]}, "scan_address_excluded"),
    ({"answers": REPORT["answers"] * 2}, "scan_address_twice"),
    ({"method": "ping"}, "scan_mac_by_ping"),
    ({"answers": [{"ip": "10.20.0.57", "macs": []}]}, "scan_mac_missing"),
    ({"answers": [{**REPORT["answers"][0], "port": 443}]}, "scan_port_by_arp"),
    ({"subnet": "10.0.0.0/8"}, "scan_subnet_size"),
])
def test_what_is_refused(api, over, code): ...   # and the previous scan is still there
def test_long_texts_are_cut(api, rows): ...      # name of 400 -> 253, vendor of 300 -> 100, 204
def test_too_many(api): ...                      # 4095 answers, 9 MACs, 101 exclusions -> 422
def test_a_report_updates_what_is_ignored(api, rows): ...  # last_ip, last_seen_at, vendor by MAC; by IP too
def test_who_may_report(api, make_client): ...
    # a viewer and a read token 403, another account 404, an ipmzt_ manager 204 with created_by_token_id set
def test_the_scanner_purpose_reaches_nothing_else(api): ...
    # a token made from PURPOSES["scanner"]: the report is 204; every GET under /api that takes get_context is 403;
    # every other write in WRITES is 403
def test_a_report_is_not_in_the_audit_log(...): ...  # in a workspace: 204 leaves no event, a 403 does
```

- [ ] **Step 3: run them**, `uv run pytest tests/test_scan_report.py -q`: they fail with 404 `path_not_found`.

- [ ] **Step 4: models and migration.** Autogenerate on a scratch database as `backend/CLAUDE.md` says; `down_revision` is the head after the merge. The upgrade only adds, so the version before it goes on working while it runs.

- [ ] **Step 5: the route** in `routers/scans.py`, `agent_scan(site_id, report, request, session, ctx)`. In this order: `require_write`, the site and `require_site_writable` as `agent_report` does, the network by site and subnet, `lock_row(session, Network, id)`, read it again (gone: `scan_network_not_found`), delete the scan and its answers, insert, update the ignored devices, commit. The time is `datetime.now(timezone.utc)`. On success set `request.state.audit_handled = True`: one event per network and hour would bury what people did, and no record changed.

- [ ] **Step 6: the token tables.** `("POST", "/api/sites/{site_id}/agent/scan")` in `WRITES` needs `scans.report`; every field of the body is `w("scans.report")`, a public subnet included. `NetworkRead.scan_ignores_pool` is `p("scans.ignored")`, and on a write `w("scans.ignored")`.

- [ ] **Step 7: run** the new file, then `uv run pytest -n auto -q` and `alembic check` on the scratch database. Expected: all pass, "No new upgrade operations detected". `uv run python -m api_errors export`.

- [ ] **Step 8: commit** `feat: accept what a network scan found`.

### Task 2: The comparison

**Files:** create `backend/scan_compare.py`; test `backend/tests/test_scan_compare.py`.

**Interfaces — produces** (dataclasses, no import of `models` or of the database):

```python
KINDS = ("not_recorded", "not_recorded_local_mac", "reserved_in_use", "mac_missing", "address_changed",
         "additional_address", "address_not_recorded", "different_device", "ip_conflict",
         "one_mac_many_addresses", "every_address_answered", "nothing_answered")
NOTICES = frozenset(KINDS[-3:])

class Party:      kind: str; id: UUID | None; name: str | None        # host appliance vip reservation gateway
class Recorded:   mac: str | None; mac_unknowable: bool = False
class Device:     party: Party; macs: set[str]; dhcp: bool;  # or an appliance here with no address
                  addrs: dict[IPv4Address, Recorded]
class Inventory:  devices: dict[UUID, Device]; owners: dict[IPv4Address, Party]
                  gateway: IPv4Address | None; pool: tuple[IPv4Address, IPv4Address] | None
class Answer:     ip: IPv4Address; macs: tuple[str, ...]; vendors: dict[str, str]; name: str | None; port: int | None
class Finding:    kind; ip; macs; name; vendor; port; pool; hint; devices: list[Party]; owner: Party | None
                  recorded: list[IPv4Address]; count: int | None
class Result:     answered: int; matched: int; leases: int; silent: int; findings: list[Finding]

def compare(method: str, targets: list[IPv4Address], answers: list[Answer], inventory: Inventory) -> Result
```

`pool` is `inside`, `outside` or `unknown`. `silent` counts what the scanner's spec calls `did not answer`, which is no finding here.

- [ ] **Step 1: port the tests.** Every case of `integrations/scanner/compare_test.go`, one for one and with the same names in snake case (`TestRows` → `test_rows`, parametrized by the table's row; `TestRow1ManyAddresses`, `TestSeveralMACsOfOneDevice`, `TestMACOnSeveralDevices`, `TestPool`, `TestSilent`, `TestExcluded`, the seven `TestRouted…`, `TestSameEveryRun`). Left out, with the reason in the module's docstring: `TestPingIsCarried` and `TestFoundIsEverythingThatAnswered` (about log lines) and the cases of a hidden owner (a token that can't read everything is refused). Add:

```python
def test_a_physical_port_has_nowhere_to_record_a_mac(): ...   # mac_unknowable + an unknown MAC -> matched, no finding
def test_a_dhcp_device_matches_at_any_address(): ...          # two scans, two addresses in the pool -> no finding
def test_an_appliance_here_with_no_address(): ...
    # inside the pool -> matched; outside it, or with no pool -> address_not_recorded
def test_no_answers_and_no_targets(): ...                     # both methods, no exception
```

- [ ] **Step 2: run**, `uv run pytest tests/test_scan_compare.py -q`: import error.
- [ ] **Step 3: write `compare`** from `compare.go` (`compare`, `compareRouted`, `dropProxies`, `judge…`, thresholds 10, 95 %, 10), keeping its comments that give a reason. Levels are gone: the page doesn't use them. The order is by address, then kind, then MACs.
- [ ] **Step 4: run**: all pass. **Step 5: commit** `feat: compare a scan with what is recorded`.

### Task 3: Reading the findings

**Files:** create `backend/routers/_scan.py`; modify `routers/scans.py`, `models.py`, `main.py` (include before `networks.router`), `token_limits.py`; test `backend/tests/test_scan_findings.py`.

**Interfaces:**
- Consumes `compare` and the tables.
- Produces `load_inventories(session, ctx, networks: list[Network]) -> dict[UUID, Inventory]`, `scan_reads(session, ctx, networks) -> list[ScanRead]`, and the routes `GET /api/scans` → `list[ScanRead]` (by site name, then subnet) and `GET /api/networks/{network_id}/scan` → `ScanRead`, 404 `scan_not_found` when there is none or it is too old; `DELETE` of the same path → 200, 404 the same way, needs `scans.ignored`: it takes the scan and its answers and leaves the ignored devices and the switch.

```python
class ScanFix(BaseModel):  kind: Literal["interface", "appliance", "port"]; id: UUID; appliance_id: UUID | None
class ScanParty(BaseModel): kind: str; id: UUID | None; name: str | None
class ScanMac(BaseModel):  mac: str; vendor: str | None
class ScanFinding(BaseModel): kind; ip; macs: list[ScanMac]; name; port; pool; hint; devices: list[ScanParty]
                              owner: ScanParty | None; recorded: list[str]; count; fix: ScanFix | None
class ScanRead(BaseModel): network_id; subnet; site_id; scanned_at; stale_at; method; answered; matched; leases; silent
                           differences: int      # the findings below, less the notices
                           pool_hidden: int; ignored: list[ScanIgnoreRead]; findings: list[ScanFinding]
```

- [ ] **Step 1: failing tests:**

```python
def test_a_find_disappears_when_it_is_recorded(api): ...
    # report .57 -> not_recorded, pool "unknown"; POST the host and its interface; GET again, no new report -> findings == []
def test_the_inventory_says_what_the_addresses_say(demo_api): ...
    # for every site network of the demo: owners of load_inventories == GET …/addresses, by ip, kind and id
def test_fix_names_the_record(api): ...
    # mac_missing on an interface / a management address / a virtual appliance's port (with appliance_id)
    # address_changed on an interface, inside and outside the pool; on an appliance, outside only
    # two recorded addresses, or a public address record -> None
def test_a_physical_port_is_a_match(api): ...
def test_the_subnet_changed_after_the_scan(api): ...   # answers outside it left out, 200
def test_an_old_scan_is_not_shown(api, rows): ...
    # 29 days: shown; 31: absent from the list, 404 on its own; with an interval of 14 days: shown at 41, not at 43
def test_stale_at(api): ...                            # no interval and 3600: +24 h; 86400: +48 h
def test_delete_a_scan(api): ...                       # gone, the ignored device and the switch stay, a new report brings it back; a viewer 403
def test_the_queries_do_not_grow(api): ...             # one scanned network and ten: the same number of statements
def test_scope(api, make_client): ...                  # another account 404 and []; a viewer reads
def test_a_limited_token(api): ...                     # scans.findings alone: 403; with all of `needs`: 200, names hidden or aliased
```

- [ ] **Step 2: run**: they fail with 404.
- [ ] **Step 3: write the loader.** What `read_network_addresses` reads, for many networks at once and with the same priority of owners; MACs are per device (a host's interfaces, an appliance's management MAC and ports). `mac_unknowable` for a further address with no port, or with a port of an appliance that isn't virtual and has no MAC. Move code out of `read_network_addresses` only where both really use it.
- [ ] **Step 4: the routes and the token rows.** Both routes need `scans.findings` and every property compared: subnet, gateway and pool of `networks`, `networks.addresses`; `ip`, `mac`, `addressing`, `host_id`, `network_id` of `interfaces`; `management_ip`, `management_mac`, `addresses`, `network_ids`, `virtual` of `appliances`; `ports.mac`; `ip`, `network_id` of `vips` and `reservations`; `public_addresses`, `interface_id`, `port_id`, `appliance_id` of `lines`. Names go through their own property; a reservation's note through `reservations.note`. `test_a_hidden_property_changes_no_answer` decides whether the list is complete.
- [ ] **Step 5: run** the file, then the whole suite. **Step 6: commit** `feat: show how the last scan differs from what is recorded`.

### Task 4: Ignoring, export and the demo

**Files:** modify `routers/scans.py`, `_scan.py`, `routers/transfer.py`, `token_writes.py`, `docs/demo-workspace.json`, `docs/demo-workspace-small.json`; tests `backend/tests/test_scan_ignore.py`, `test_transfer.py`, `test_demo_workspace.py`.

**Interfaces — produces:**
- `POST /api/networks/{network_id}/scan-ignores` `{mac | ip, note?}` → 201 `ScanIgnoreRead{id, mac, ip, note, vendor, last_ip, last_seen_at}`; `DELETE …/scan-ignores/{ignore_id}` → 200. Codes `scan_ignore_one` 422 (neither or both), `scan_already_ignored` 409, `scan_ignore_not_found` 404. Both need `scans.ignored`. `vendor`, `last_ip` and `last_seen_at` are filled in from the stored scan when the device is in it.
- `PUT /api/networks/{id}` takes `scan_ignores_pool`.
- In the export, on a network: `scan_ignores_pool`, `scan_ignores: [{mac, ip, note}]`.

- [ ] **Step 1: failing tests:**

```python
def test_ignored_by_mac_at_any_address(api): ...       # ignored at .143, answers at .150 -> still hidden
def test_ignored_by_ip_behind_a_router(api): ...
def test_ignored_on_one_network_only(api): ...
def test_several_macs_need_all(api): ...
def test_what_cannot_be_hidden(api): ...               # ip_conflict and different_device listed with the MAC ignored
def test_the_pool_switch(api): ...
    # hides not_recorded and not_recorded_local_mac inside; not reserved_in_use, not address_changed, not outside
    # pool_hidden counts them; an ignored device isn't counted there; with no pool recorded nothing changes
def test_differences_leaves_them_out(api): ...
def test_list_again(api): ...
def test_export_and_import(api): ...                   # the switch and both kinds come back; no scan in the document
def test_an_older_document(api): ...                   # neither key -> false and none
def test_twice_in_a_document(api): ...                 # the same MAC twice on a network -> 422 naming the row
```

- [ ] **Step 2: run**, they fail. **Step 3: write it.** Hold the network's row before the "already ignored" check. Refuse a mesh network. The list in the import row has `max_length` and `fail_fast`; it counts in `MAX_IMPORT_ROWS`.
- [ ] **Step 4: the demo**, through the app as working rule 5 says: on `10.10.20.0/24` the switch on, one device ignored by MAC with the note `Guest phone`, one by IP. Then `uv run python -m tests.small_demo`.
- [ ] **Step 5: run** the whole suite. **Step 6: commit** `feat: ignore what a scan finds, one device or a network's DHCP pool`.

### Task 5: The scanner sends

**Files:** in `integrations/scanner/`: create `client.go`, `client_test.go`; modify `main.go`, `report.go`, `names.go`, `config.go` and their tests; delete `compare.go`, `inventory.go` and their tests (the `mac` type and its test move to `probe.go`); `README.md`, `.env.example`, `.github/workflows/verify-scanner.yml` where they name the old behaviour.

**Interfaces — produces:** `func (c *client) report(ctx context.Context, n netip.Prefix, r scanReport) error`, `scanReport` marshalling to the body of Task 1.

- [ ] **Step 1: failing tests** against an `httptest` server:

```go
func TestInterval(t *testing.T)              // sent as seconds; absent with SCAN_RUN_ONCE
func TestReportBody(t *testing.T)            // exact JSON for ARP and for ping; excluded only what overlaps the network
func TestOneRequestPerNetwork(t *testing.T)  // no GET at all; path /api/sites/{id}/agent/scan; extra headers and token sent
func TestAFailedScanIsNotReported(t *testing.T)
func TestAnEmptyScanIsReported(t *testing.T)
func TestAFailedReport(t *testing.T)         // the other networks go on; RUN_ONCE exits 1
func TestWhatTheLogSays(t *testing.T)
// 403                         -> "the token can't report a scan: make one for the Scanner purpose"
// 404 path_not_found          -> "this IPMaze doesn't take scans: update it"
// 404 scan_network_not_found  -> names IPMAZE_SITE_ID and X-Tenant-ID, as the old message did
// never the token or a header's value
func TestMoreThanEightMACs(t *testing.T)     // the first eight, sorted
func TestTooManyExclusions(t *testing.T)     // over 100 in one network: a configuration error on SCAN_EXCLUDE
func TestLogLines(t *testing.T)              // scan done: network, method, answered; found at DEBUG: ip mac vendor name port ping
```

- [ ] **Step 2: run** `go test ./...`: they fail to build. **Step 3: write it.** Names are asked for every address that answered; the limits stay 10 at a time, 2 seconds each, 10 for a network. The memory of findings already written goes away with the findings.
- [ ] **Step 4: README.** The token (a `read-write` one, purpose Scanner), where the differences are seen, what the log still says.
- [ ] **Step 5: run** `gofmt -l .`, `go vet ./...` for both architectures, `go test -race -count=1 ./...`, actionlint. **Step 6: commit** `feat(scanner): send IPMaze what answered`.

### Task 6: The network page

**Files:** create `src/api/endpoints/scans.ts`, `src/components/scan/{ScanFinds,FindRows,IgnoreDialog,IgnoredDialog}.tsx`, `src/lib/scanFinds.ts`, `src/i18n/locales/en/scan.json`; modify `src/api/schemas.ts`, `NetworkDetailPane.tsx`, `AddressMap.tsx`, `src/lib/offlinePrefetch.ts`, `src/lib/tokenLimits.ts` and the token form (a property that isn't readable, an area without switches, the purpose `scanner`), `i18n/resources.ts`.

**Interfaces — produces:** `SCANS_KEY = ["networks", "scans"]`, under `["networks"]` so that every write that refreshes the networks refreshes the finds; `listScans()`, `ignoreDevice()`, `listAgain()`; `scanOf(scans, networkId)`; `offers(f: ScanFinding): "register" | "add-mac" | "change" | "update-address" | "open" | null`; `isPoolUnknown(f)`; `FindRows({ finds, scan, canWrite, onRegister })`.

- [ ] **Step 1: check the refresh first.** Every write of a host, an interface, an appliance, a port, a VIP, a reservation and a public address must invalidate `["networks"]`; list the ones that don't and add it there.
- [ ] **Step 2: the section.** Title "Found by the scan" with the count, "Last scan 5 minutes ago" (in the warning tone after `stale_at`), "2 ignored" and a menu with "Delete this scan" (asked again before it is done) on the right. Rows as in the mock. The row "DHCP pool 10.20.0.100 – .199" with the switch "List unknown devices" and, off, "2 not listed"; no such row when no pool is recorded or the scan is by ping. The three notices as one line each above the list. Absent when the network has no scan. A viewer sees no buttons and no switch, but "Open" stays.
- [ ] **Step 3: the two dialogs**, "Ignore 10.20.0.143" with the optional note and, for a random MAC, the sentence of the mock; "Ignored devices" with "List again".
- [ ] **Step 4: the map**: a ring in the warning colour and the legend "Seen, not recorded" on addresses of `not_recorded*` findings that are listed.
- [ ] **Step 5: check.** `npm run typecheck`, `npm run build`; in a browser, light and dark, at 1440 and 390 pixels: a scan with every kind of finding, none, an old one, a viewer, offline. **Step 6: commit** `feat: show on a network's page what the scan found`.

### Task 7: Registering and correcting

**Files:** create `src/components/scan/UpdateAddressDialog.tsx`; modify `HostFormModal.tsx`, `InterfaceFormModal.tsx`, `ApplianceFormModal.tsx`, `NetworksPage.tsx`, `src/lib/scanFinds.ts`.

**Interfaces — produces:** `prefillOf(f: ScanFinding, scan: ScanRead): { hostname: string; network_id: string; ip: string | null; mac: string | null; addressing: Addressing; seenAt: string }`; `HostFormModal`, `InterfaceFormModal` and `ApplianceFormModal` take it as `found`.

| Finding | `addressing` | `ip` |
|---|---|---|
| inside the pool | `dhcp` | null; choosing Reserved fills in `seenAt` |
| `reserved_in_use` inside the pool | `reserved` | the address |
| anything else | `static` | the address |

- [ ] **Step 1: the form.** The line "Found by the scan: 10.20.0.114 · 00:00:5E:00:53:14 · Example Devices, Inc. · inside the DHCP pool"; the hostname is the first label of the name, empty without one; no interface name; Virtual when `hint` says so; under the address "Seen by the scan, not recorded" in place of "free".
- [ ] **Step 2: the two links of that line.** "It's an appliance" closes the host form and opens `ApplianceFormModal` with the site, the name, the management network, address and MAC; what was typed in the hostname goes with it. Inside the pool the address is empty, with "Seen at 10.20.0.114, inside the DHCP pool. Type it only if it never changes." "Add to one you already have" is one picker of hosts and appliances: a host opens its interface form with the same `found`; an appliance opens its own form with the empty management fields filled in, or, when it has a management address, one further address added.
- [ ] **Step 3: Add MAC and Change to .73**: one `PUT` on `fix`, with no dialog. An error is shown and the row stays.
- [ ] **Step 4: Update address**: the dialog of the mock. Dynamic sends `{addressing: "dhcp", ip: null}`, Reserved `{addressing: "reserved", ip}`.
- [ ] **Step 5: check** as in Task 6, and that after each of these the row is gone without a new scan. Changing Dynamic to Reserved and back keeps what was typed. An appliance registered with no address inside the pool leaves no finding. **Step 6: commit** `feat: register or correct a device from what the scan found`.

### Task 8: All the networks

**Files:** create `src/pages/FoundPage.tsx`, `src/components/scan/RegisterSeveral.tsx`; modify `App.tsx`, `vite.config.ts` (`SPA_ROUTES`), `HomePage.tsx`, the page titles.

- [ ] **Step 1: the Home line** "9 differences found by the scan", next to the incomplete records; the sum of `differences`, absent at 0. A failed or offline read shows no line and no error.
- [ ] **Step 2: `/found`**: a section per network with something to list, "Nothing differs from what is recorded." when none has, `Register several`.
- [ ] **Step 3: Register several**: the findings `offers` calls `register`. Ticked when they have a name; a row without one can be ticked once a name is typed. The addressing column is the choice in the pool, Dynamic to start with (Reserved for `reserved_in_use`), else "Static". The kind column is one choice: Physical host, Virtual host, Switch, Router, Access point; for the last three the addressing column says "Management address", or "No address" inside the pool. One after the other: an appliance is one `createAppliance`; a host `createHost`, `createInterface`; when the second is refused, `deleteHost`; when that fails too, the row says the host was left and links to it. At the end the refused rows stay with their reason, the others are gone.
- [ ] **Step 4: check** in the browser, with one address taken meanwhile by another tab. **Step 5: commit** `feat: list what the scan found on every network`.

### Task 9: Documentation and translations

- [ ] The other nine languages of every new key; `node scripts/i18n-coverage.mjs` reports none missing.
- [ ] `docs/api.md` (the report, the reads, the purpose), `backend/llms.txt`, `backend/CLAUDE.md`, `frontend/CLAUDE.md`, `integrations/CLAUDE.md`, the root `CLAUDE.md` (one bullet in the domain model: what a scan stores and what it never does), `README.md`, `docs/README.md`, `SECURITY.md` (a Scanner token can find out which subnets a site has, and send a false scan). In the scanner's first spec, one line at the top: the comparison is now IPMaze's.
- [ ] Run `test_openapi.py`, `test_demo_workspace.py`, the frontend build. Commit `docs: say how a scan gets into IPMaze`.

### Task 10: The whole thing, for real

- [ ] Build both images. On a throwaway Docker network with an invented subnet: IPMaze with that network recorded, the scanner with a Scanner token, and three containers: one recorded with the right MAC, one recorded with another, one not recorded.
- [ ] Check in the browser and over the API: three answers, one match, `different_device`, `not_recorded`; register the unknown one, the row goes; stop it and scan again, nothing says it is gone; ignore, list again; the same with the scanner behind a router (ping and TCP).
- [ ] The API contract job locally (`.github/api-contract/run.sh`) on SQLite and on a throwaway `postgres:17-alpine`, as `verify-backend.yml` does, where the migration is tried too; the whole backend suite (SQLite only, like CI); the frontend build, the Go tests: in parallel where they don't share anything.
- [ ] Remove the containers, the network and the images made for this.

### Task 11: On a real network, only when the human says so

Not for an agent, and not part of what is finished without it.

- [ ] A throwaway IPMaze on this machine with a copy of the human's inventory, the scanner on the network they name, both outside the repository. Their own instance is only read, once, for the copy.
- [ ] Nothing of it in the repository, a commit, a report or a memory. At the end remove both, the copy and the token's file, and remind them to revoke the token.
