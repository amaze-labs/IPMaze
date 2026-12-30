# What the scanner finds, in IPMaze: design (#595)

The second step of `2026-12-29-network-scanner-design.md`. The scanner sends
IPMaze what answered; IPMaze shows how that differs from what is recorded, and a
person confirms each difference or ignores it. Nothing is recorded by itself.

## Why

The scanner's log says what is wrong with the inventory, but whoever reads it
then types everything by hand somewhere else. The right place is the page of the
network, with the form already filled in.

## Goals

- One press from "there is a device at .57" to the host form with its name,
  network, address and MAC.
- A difference disappears as soon as the record is corrected, not at the next scan.
- Phones and guests can be silenced, one device or a network's whole DHCP pool.
- The scanner's token can report a scan and nothing else: it reads nothing, and
  can't touch a host or a network.
- IPMaze takes what was seen from any integration, not only from our scanner:
  another one may read a router's ARP table and send the same report.
- Who runs no scanner sees nothing new, like the speedtest.

## Non-goals

- Creating or changing a record without a person, whatever the token.
- A history of scans, first / last seen, "silent for N days". Only the last scan
  of a network is kept.
- Alerts, emails, a menu entry. Registering what was found as a VIP. IPv6.
- Saying that a device is gone. The silent addresses are a count, never a list.
- Starting a scan from IPMaze: the scanner only makes outbound calls.

## Approaches

**A — the scanner compares and sends the differences.** Little to do in IPMaze,
but a difference stays on the page until the next scan, up to an hour after the
host was registered. The token must read almost everything, and an alias or a
hidden name reaches the page. Rejected.

**B — the scanner sends what answered, IPMaze compares when somebody looks
(chosen).** The rule the rest of IPMaze follows: what can be worked out is never
stored. The token needs no read access. The comparison is written once, in
Python, next to the data it reads. The price: the scanner's log no longer says
what differs, only what answered.

**C — B, and the scanner keeps its own comparison for the log.** The log goes on
saying what differs, at the price of the same fifteen rules in two languages,
kept in step for ever. Rejected.

With B the scanner's `compare.go` and `inventory.go` go away, with their tests:
the cases are ported one by one to the Python tests. No version with them was
released.

## What an integration sends

`POST /api/sites/{site_id}/agent/scan`, once per network and scan:

```json
{
  "subnet": "10.20.0.0/24",
  "method": "arp",
  "interval_seconds": 3600,
  "excluded": ["10.20.0.200/29"],
  "answers": [
    {"ip": "10.20.0.57", "macs": [{"mac": "00:00:5E:00:53:57", "vendor": "Example Devices, Inc."}],
     "name": "printer-02.lan"}
  ]
}
```

- The network is found by its subnet at the site. None, or more than one, is an
  error that says so (404 `scan_network_not_found`, 409 `scan_network_ambiguous`).
  So a token that can report can find out which subnets a site has: accepted,
  because without it a wrong configuration couldn't be told from an empty network.
- `method` is `arp` or `ping`. With `arp` every answer has a MAC and no port; with
  `ping` none has a MAC, and `port` says which one accepted when it was found by
  TCP. Anything else is a 422.
- `interval_seconds` is how often the sender scans, 60 to a year; left out when it
  doesn't know, like a scan started by cron.
- An address outside the subnet, or excluded, or twice in the list is a 422.
- `name` is cut at 253 characters, `vendor` at 100. Both are what a device or a
  list says: shown as text, never compared. A name becomes a hostname only when a
  person presses the button and saves.
- IPv4, `/20` to `/30`, like the scanner. At most 4,094 answers, 8 MACs each and
  100 exclusions, every list with its `max_length`.
- The answer is 204, with nothing in it: how many addresses match would tell a
  stolen token, one address at a time, what is recorded.
- It replaces the network's previous scan, whoever sent it, in one transaction,
  with the network's row held. The time is the server's. An empty list is a valid
  scan.
- A report that is accepted isn't in a workspace's activity log: one line per
  network and hour would bury what people did. A refused one is.
- A network that couldn't be scanned (cable out, no interface) isn't reported:
  the last scan stays, with its age, and the reason is in the scanner's log.

The scanner asks the reverse DNS for every address that answered, because it no
longer knows which are recorded: 10 at a time, 10 seconds for a network, as now.
`SCAN_DNS=false` turns it off.

## What is stored

| Table | Row | |
|---|---|---|
| `network_scan` | one per network, `network_id` the key | `method`, `scanned_at`, `interval_seconds`, `excluded`, the token that reported |
| `network_scan_answer` | one per network and address | `macs` (JSON, with the vendors), `name`, `port` |
| `network_scan_ignore` | one per network and device | `mac` or `ip`, exactly one (a CHECK); `note`; `vendor`, `last_ip`, `last_seen_at` |
| `network` | a new column | `scan_ignores_pool`, false |

The three tables hang on the network with CASCADE and have no owner columns:
whoever may read or change the network may read or change them, and they follow
it when a workspace is converted or deleted.

A report brings `last_ip` and `last_seen_at` of the ignored devices up to date.

A choice a person made is in the export, what an agent reported is not, like the
speedtests: `scan_ignores_pool` and `scan_ignores` (`mac` or `ip`, `note`) on the
network, and nothing of the scan. The demo gets one network with the switch on
and both kinds of ignored device.

## The comparison

The two tables of the scanner's spec, but for the two cases below, as one pure function
(`backend/scan_compare.py`): recorded devices and the answers in, findings out.
It runs when the findings are read. Its inventory is loaded once for all the
networks asked for.

A further address of a physical appliance counts as having
nowhere to record a MAC, port or no port, because IPMaze refuses a MAC on a front
panel's port. An unknown MAC there is a match, unless the port still has one from
before.

Row 10 also holds for an appliance whose management network is this one with no
management address: that is how IPMaze says "it is here, on an address that isn't
recorded", and inside the pool any address is then a match.

`GET /api/scans` (all the networks with a scan) and `GET /api/networks/{id}/scan`
give the same object per network:

- `scanned_at`, `stale_at`, `method`, the counts, `pool_hidden` (how many the switch hides);
- `ignored`: the devices ignored, with their id;
- `findings`: `kind` (a closed set), `ip`, `macs`, `name`, `vendor`, `port`,
  `pool`, the `devices` involved and the `owner` of the address by kind, id and
  name, `recorded` addresses, and `fix`.

`fix` is the one record a button would change, null when there isn't exactly one.
The rule is the server's, the page only draws the button:

- `mac_missing`: the interface, the appliance (its management MAC), or the port of
  a virtual appliance, with the appliance's id because its route needs it. Not
  when that MAC answered at an address of another owner in the same scan, a VIP
  aside: a router doing proxy ARP, or machines behind one MAC, and one press would
  record it on a host it isn't of;
- `address_changed`: the interface or the appliance (its management address), when
  that is the device's only recorded address on the network and the MAC recorded
  with it is one of those that answered. With another MAC of the device, or with
  none recorded there (a bond whose members have it), the old address may still be
  right. For an appliance only outside the DHCP pool: its management address can't
  say it is a lease.

| Finding | Button | What it does |
|---|---|---|
| `not_recorded`, `not_recorded_local_mac` | Register | the form of a host or of an appliance, filled in |
| `reserved_in_use`, MAC unknown | Register | the same; saving uses the reservation up, as today |
| `reserved_in_use`, MAC of a recorded device | Open | the device's page: registering it would make a second one |
| `mac_missing` with `fix` | Add MAC | writes the MAC on `fix` |
| `address_changed` with `fix`, outside the pool | Change to .73 | writes the address on `fix` |
| `address_changed` with `fix`, inside the pool | Update address | asks dynamic or reserved first (below) |
| `mac_missing` or `address_changed` without, `additional_address`, `address_not_recorded` | Open | the device's page |
| `different_device`, `ip_conflict` | Open | the page of the address's owner, else of the device; none when neither is recorded |
| `one_mac_many_addresses`, `every_address_answered`, `nothing_answered` | none | a notice above the list: the scan says little about this network |

Every button uses the routes that exist (`POST /api/hosts`, `PUT` of an
interface, an appliance, a port), with their checks. When one refuses, its error
is shown and the finding stays. There is no "confirm" to store: once the record is
right the comparison no longer finds the difference.

### A host or an appliance

The scan can't tell a switch from a server, so Register opens the host form, the
usual case, and the line above it says what else it may be:

- **It's an appliance** opens the appliance form instead, with the name, the site,
  the management network, address and MAC. The person picks the kind.
- **Add to one you already have** lists hosts and appliances. A host gets a new
  interface, in its form, filled in. An appliance gets the management fields that
  are empty, or a further address when it already has a management one.
- An appliance can't be on DHCP in IPMaze: inside the pool the form has the MAC
  and the network and no address, and says that one can be typed if it never
  changes.
  Except on an address that a reservation of ours keeps (`reserved_in_use`):
  somebody already decided that it is fixed, so the appliance gets it as its
  management address, and saving uses the reservation up. In "Register several"
  too, whatever lease was picked before the kind became an appliance's.

### A device inside the DHCP pool

The scan sees an address in the pool; it can't see whether the server gives it to
that device every time. Only a person knows, so the page always asks, with the
Lease choice the interface form already has:

| Choice | Saved as | Afterwards |
|---|---|---|
| **Dynamic** | `dhcp`, the MAC, no address | a match at whatever address it answers |
| **DHCP reservation** | `reserved`, the MAC and the address seen | listed as `address_changed` if it answers elsewhere |

- **Register** opens the host form on DHCP with Dynamic chosen, and says "Seen at
  .143, inside the DHCP pool". Choosing DHCP reservation fills the address in. Static
  stays available in the form, for a device with an address of its own in there.
- Dynamic comes first because it is the harmless mistake: the device is recorded
  and nothing false is said about its address.
- An address kept with a reservation of ours (`reserved_in_use`) opens on DHCP
  reservation instead, with the address: as Dynamic our reservation would never be
  used up and the finding would stay.
- **Register several** has the same choice on each row that is in the pool,
  Dynamic to start with.
- **A recorded host that now answers in the pool** gets the same question in a
  small dialog, which shows what will be saved: Dynamic clears its old address, DHCP
  reservation writes the new one. It opens on what is recorded: on DHCP
  reservation when the old address is one, which `fix` says as `addressing`, so
  that one press never drops a reservation.
- Under an address the scan has seen, the form says so instead of "free".
- Behind a router no MAC is seen, so the pool's addresses are only counted, never
  proposed: a lease couldn't be told from a device already recorded.

Outside the pool, or with no pool recorded, a device is `static` with its address,
and the form can still change that. Behind a router the MAC field stays empty.

The hostname proposed is the first label of the DNS name: `printer-02` from
`printer-02.lan`. With no name the field is empty, for the person to fill in.

## Ignoring

- **One device**, `POST /api/networks/{id}/scan-ignores` `{mac | ip, note}`: by
  MAC, whatever address it gets on this network; by IP where the scan has no MAC.
  Undone with `DELETE /api/networks/{id}/scan-ignores/{ignore_id}`.
  An IP outside the subnet is refused, but not by an import: the subnet may have
  been edited since.
- **The unknown devices in the pool**, `scan_ignores_pool` on
  `PUT /api/networks/{id}`: hides `not_recorded` and `not_recorded_local_mac`
  inside the pool, nothing else. With no pool recorded it hides nothing and the
  page has no switch.
- A finding with several MACs is hidden only when all of them are ignored.
- `ip_conflict` and `different_device` are always listed and have no Ignore:
  somebody is on an address that belongs to somebody else.
- What is ignored isn't in `differences`, on the Home or on the address map.
- It belongs to a network, not to the workspace: a device that turns up on
  another network is news there.

## Pages

The screens were drawn and approved on 2026-12-29. The section on a network:

```
Found by the scan            21 answered · 5 differences · 12 min ago   2 ignored
─────────────────────────────────────────────────────────────────────────────────
.57   printer-02 · Example Devices, Inc.   Not recorded        [Register] [Ignore]
.12   nas-01                               MAC not recorded    [Add MAC]  [Ignore]
.73   switch-lab                           Was .72             [Change to .73] [Ignore]
.20   web-01                               Another device has this address  [Open]
DHCP pool .100 – .199                               List unknown devices  (on)
  .143  pixel · random MAC                 Not recorded        [Register] [Ignore]
```

The menu of the section has "Delete this scan". With the switch off the pool's row stays and says "1 not listed".

- **Network page:** "Found by the scan" between the facts and the address map,
  only when the network has a scan. The pool's unknown devices are a group with
  the switch; "2 ignored" opens the list with "List again". On the map an address
  seen and not recorded has a ring.
- **Home:** one line, "9 differences found by the scan", only when there are any.
- **`/found`:** the findings of every network, and "Register several": the
  unknown devices, ticked when they have a name. Each row says what it is: physical
  or virtual host, switch, router, access point. It creates them one by one
  and says which were refused and why; the others are created. When a host is
  created and its interface refused, the page deletes that host again, or a second
  try would make another; if it can't, it says so with a link to it.
- **An old scan:** the time is shown as a warning after two intervals without a new
  one, never before 24 hours (`stale_at`). After three intervals, never before 30
  days, a scan is no longer shown, counted or drawn: the scanner was removed.
- **A network given another subnet:** a scan that has answers, all of them outside
  the subnet the network has now, counts as no scan until the next one. It would
  say that nobody answered. A scan that really had no answers stays.
- **Delete this scan**, `DELETE /api/networks/{id}/scan`, for a scanner that was
  removed or a scan that was wrong. It takes what was seen; the ignored devices and
  the switch stay. The next report brings the section back.
- A `viewer` sees the findings and no buttons.

## Token

An area of its own, `scans`, because an area that is on opens its routes: as a
property of `networks`, reporting would also have opened the list of networks.

- `scans.report`, written only: the report. The addresses in it are what was
  seen, not records, so a public one doesn't ask for `lines.public_addresses`.
- `scans.findings`, read only: both GET routes. They also need every property the
  comparison uses (addresses, MACs, addressing, the pool, the gateway,
  reservations, public addresses), and are refused as a whole without one:
  whether a finding exists would tell what the token can't read. Names are only
  shown, so each follows its own property, hidden or as an alias. The `name` a
  device gives of itself is usually the recorded one: it is withheld unless the
  token reads both `hosts.hostname` and `appliances.name` as they are, not as an
  alias.
- `scans.ignored`: the ignored devices, `scan_ignores_pool` and deleting a scan. Who reports can't
  silence.

A new purpose, **Scanner**: `scans.report` and nothing else. It needs a
`read-write` token, or a workspace's `manager` one, which without limits could
change everything: the README and the form suggest the purpose. Stolen, it can
send a false scan, which changes no record without a person.

## The scanner

- `SCAN_NETWORKS`, `SCAN_EXCLUDE`, how it probes and when: unchanged, but on its
  own segment it pings only at `DEBUG`, whose lines are all that says it. It sends
  `SCAN_INTERVAL_SECONDS`, but not with `SCAN_RUN_ONCE`.
- It makes one kind of request, the report. The version that only logged asked
  for a read token: that one is refused with 403, and the log says which token to
  make.
- An IPMaze without the route answers 404 `path_not_found` or, in the released
  image, 405 `method_not_allowed`: the log says to update IPMaze. A report that
  fails is dropped: the next scan replaces it anyway.
- A scan which failed or was cut short in any pass isn't sent: it would take the
  place of the last good one.
- The log has one `scan done` per network with `method` and `answered`, the
  errors, and at `DEBUG` one `found` line per address, now without the device.
  What differs is only in IPMaze.

## Tests

- Every case of `compare_test.go`, in Python, on the same invented addresses.
- The report: refused values, replacing, two at once on one network, the network
  deleted meanwhile, a viewer, another account, the Scanner purpose trying every
  other route.
- Each finding corrected through its button disappears without a new report,
  a reserved address inside the pool included.
- The answers of the GET routes don't change with a value the token can't read.
- Export and import of the ignored devices and the switch; an older document.
- The scanner against a real IPMaze, then on a real network with a device that
  isn't recorded, which no test on a real network has seen yet.

## Order

1. IPMaze: tables, report, comparison, reading, ignoring, token.
2. The scanner sends instead of comparing.
3. The pages.
4. `docs/api.md`, `llms.txt`, the READMEs, the demo, the translations.

One pull request, or the scanner would be released in a form that is about to
change.

## Left to the builder

Names of the internal modules, the texts of the errors and of the notices, how
the address map gets the marks, the layout of the pages on a phone beyond what is
drawn.
