# Device API

Contract for both switch firmwares, [`hue-round-switch`](https://github.com/tineira/hue-round-switch)
(`product: "round"`) and [`hue-simple-switch`](https://github.com/tineira/hue-simple-switch)
(`product: "simple"`), and for `push-from-bridge`. Postgres is the source of truth. There is no server-side `INGEST_TOKEN`.

## Host and TLS

`CONSOLE_URL` is the URL the installer wrote to the board (`HUESET url`): the `DEVICE_CONSOLE_URL` of the console that ran Setup (docs/archive/specs/self-hosting.md §2.1). When that console does not set it, Setup writes `BETTER_AUTH_URL`, else the origin of the Setup page. Boards set up from the hosted console get:

```
CONSOLE_URL=https://hue.tineira.com
```

A self-hosted console writes its own origin, such as `https://hue.example.org` or `http://192.168.1.20:3000`. Setup shows the URL before it writes it, and asks before it moves a board whose stored URL has another host (`HUEGET` `url`). The firmware has no compiled-in console URL; it reads the `console` NVS namespace only.

The USB side (Improv, `HUESET`, `HUEGET` / `HUESTA`, `HUEPAIR`, `HUECLR`, `HUEBOOT`, the NVS the installer writes, flashing) is in [`usb-protocol.md`](usb-protocol.md). Setup (`/setup`) flashes and provisions boards from the browser; nothing is compiled into the firmware. OTA (below) is live for Simple firmware ≥ 0.6.0 and Round firmware ≥ 0.6.0; design history in `docs/archive/specs/ota.md` (Simple) and `docs/archive/specs/ota-round.md` (Round).

Over `https://`, device TLS **must verify** the console certificate (Arduino ESP32 cert bundle, public CAs only; a private CA does not work, see docs/archive/specs/self-hosting.md §2.4).
Do **not** call `setInsecure()` for `CONSOLE_URL`. `setInsecure()` is only for
the Hue Bridge (self-signed).

Plain `http://` (a LAN console or local dev) has no TLS. A board cannot reach `localhost`; point it at the machine's LAN address, such as `http://192.168.1.20:3000`, with `DEVICE_CONSOLE_URL`.

The installer writes the console URL over USB (`HUESET url`). Firmware accepts any `http://` or `https://` URL that fits, with no host allowlist. This is on purpose: self-hosted consoles, often plain `http://` on a LAN, must work. Writing it needs physical USB access, which can reflash the board anyway.

## Auth

Device endpoints use the console API key, not a Hue application key and not a
human login.

```
Authorization: Bearer <CONSOLE_TOKEN>
Content-Type: application/json
```

The token looks like `hsw_…`. The server stores **SHA-256(token)** only. A
revoked or unknown key returns `401`, and so does any key for a MAC its owner
Blocked (§ Home Wi‑Fi networks). Recipes already in NVS keep running on
the LAN.

Human UI uses a Better Auth session cookie (`hsw.session_token`), obtained by
Google, GitHub or an emailed code on the hosted console, or by a password on a
self-hosted console without email. Sign-up and accounts:
`docs/archive/specs/multi-user-accounts.md`. That cookie is **not** valid as a device
Bearer token.

Errors are JSON: `{ "error": "<code>", "details"?: "…" }`.

| Status | error |
| --- | --- |
| 400 | `invalid_json`, `invalid_payload`, `validation_error`, `product_required` (`register` only: `mac` without a valid `product`), or a field message |
| 401 | `unauthorized` |
| 403 | `account_suspended`: the key's owner is suspended. NVS recipes keep running, as with a revoked key. |
| 403 | `limit_reached` (`register` only): it would create a **new** switch or Bridge past the account's limit. `details`: `"switches"` or `"bridges"`. Updates to existing ones are never refused. |
| 404 | `not_found` |
| 410 | `gone` (`/api/ingest` only) |
| 413 | `payload_too_large` (`register` only): body over the account's snapshot limit (512 KB by default) |
| 429 | `rate_limited`: too many requests from one IP (Vercel Firewall rule on `/api/device/*`). `Retry-After` in seconds. |
| 500 | `database_error`: a database query failed. No `details`; the cause is only in the server log. Retry later. |
| 503 | `busy`: the switch's Wi‑Fi state changed under the request several times in a row (`register`, `config`, and the home Wi‑Fi routes). Retry later; it never means revoked or Blocked. |
| 503 | `database_not_configured` |

Field messages on `400` are plain sentences in `error`, such as
`mac must be 12 hex digits` (`register`) or `mac query parameter is required`
(`config`). `validation_error` comes from the console's own endpoints (below),
not from `/api/device/*`. `/api/ingest` answers `410` with `message` instead of
`details`.

Firmware treats every non-200 except `401` as a failed call and retries (§
"Poll cadence"), so `403`, `413`, `429`, `500` and `503` need no firmware change.

MAC is 12 hex digits, case-insensitive, `:` / `-` allowed on input. Stored and
returned lowercase without separators (`aabbccddeeff`).

---

## `POST /api/device/register`

Register this switch (if `mac` is present) and replace the topology snapshot
for `bridgeid`. Last snapshot for that `bridgeid` wins. Several XIAOs paired
to the same bridge share one tree.

Exception: a register with `lights: []` never replaces a stored snapshot for that
`bridgeid` that has at least one light (a Bridge that answered `200` with empty
data). The stored `lights`, `rooms`, `scenes` and `receivedAt` are kept; the rest
of the request (switch row, `firmware`, `bridge_ip`, `channels`, `product`) is
applied as usual. A first register with `lights: []` is stored, since there is
nothing to keep.

If the switch was already registered and `bridgeid` changes, stored recipes,
pages and Simple channel settings for that MAC are deleted and `rev` is **incremented** (never reset to
`0` as an “empty” signal). Firmware writes NVS only when remote `rev` is
greater than local.

### Request

```
POST /api/device/register HTTP/1.1
Host: hue.tineira.com
Authorization: Bearer hsw_…
Content-Type: application/json
```

```json
{
  "mac": "aabbccddeeff",
  "firmware": "0.3.0",
  "bridgeid": "001788FFFE123456",
  "bridge_ip": "192.168.100.12",
  "source": "xiao",
  "channels": [
    { "id": "boot", "gpio": 9, "label": "BOOT" },
    { "id": "d0", "gpio": 0, "label": "D0" },
    { "id": "d1", "gpio": 1, "label": "D1" },
    { "id": "d2", "gpio": 2, "label": "D2" }
  ],
  "lights": [
    { "id": "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", "name": "Velador", "on": true, "caps": ["dim", "ct"] }
  ],
  "rooms": [
    {
      "id": "11111111-2222-3333-4444-555555555555",
      "name": "Living",
      "grouped_light_id": "66666666-7777-8888-9999-000000000000",
      "light_ids": ["aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"],
      "rtype": "room"
    }
  ],
  "scenes": [
    {
      "id": "99999999-aaaa-bbbb-cccc-dddddddddddd",
      "name": "Relax",
      "group_rtype": "room",
      "group_rid": "11111111-2222-3333-4444-555555555555"
    }
  ]
}
```

| Field | Required | Notes |
| --- | --- | --- |
| `bridgeid` | yes | Hue bridge id |
| `lights` | yes | **Required array** (omit or non-array → 400). May be empty `[]` if the Bridge really has no lights. Each item needs `id`, `name`. `on`, `caps[]` optional |
| `rooms` | yes | **Required array** (omit or non-array → 400). May be empty `[]`. `id`, `name` required. `grouped_light_id` is the room-wide target. `light_ids[]` are light resource ids in that room/zone. `rtype` is optional (`room` \| `zone`) |
| `scenes` | yes | **Required array** (omit or non-array → 400). May be empty `[]`. `id`, `name` required. `group_rtype` / `group_rid` locate the scene under a room or zone |
| `channels` | yes when registering a GPIO board | `{ id, gpio, label }`: the pins the board has. Empty array allowed. Round Display may send `[]`. Simple firmware < 0.3.0 also sends `kind` (`maintained` \| `momentary`); it is accepted and ignored, because the user picks each channel's type in the console. Simple firmware ≥ 0.5.0 sends `boot` and `d0`–`d5` (seven channels); older Simple firmware sends `boot`, `d0`–`d2` |
| `product` | yes (with `mac`) | `"round"` or `"simple"`. A register with `mac` and no valid `product` is refused with `400 product_required`; the console no longer guesses the product from `channels`. Wipe round→simple **only** when a stored Round registers with `"product": "simple"` |
| `mac` | firmware: yes | Omit for `push-from-bridge` topology-only upload |
| `firmware` | no | `major.minor.patch`. Stored as the switch's firmware; any other value is ignored and the stored one is kept; the config poll also reports it (below) |
| `label` | no | Console display name on **first** insert only. Later registers do not overwrite a name set in the UI. Not sent to the board |
| `bridge_ip` | no | LAN address of the Bridge; not a tunnel |
| `source` | no | Default `xiao` if `mac` is set, else `unknown`. Script uses `push-from-bridge` |
| `wifi_pk` | Simple ≥ 0.9.0, Round ≥ 0.11.0 | The switch's Wi‑Fi key: X25519 public key, base64url without padding, exactly 43 characters. Firmware with home Wi‑Fi networks sends it on every register. What the console does with it: § Home Wi‑Fi networks, "Switch Wi‑Fi key" |
| `wifi_list` | with `wifi_pk` | The switch's applied list without passwords: `[{ "id", "role", "next", "ssid" }]` (§ Home Wi‑Fi networks, "Register: `wifi_list`") |

A register without `wifi_pk` and `wifi_list` behaves exactly as before these
fields existed, except that a register without `wifi_pk` from a switch whose key
the console already holds raises a conflict (§ Home Wi‑Fi networks). A
malformed `wifi_pk` (not 43 base64url characters, or a low-order X25519 key,
§ "Switch Wi‑Fi key") is ignored: the register succeeds as without it and
answers `"wifi_pk_error": "<field message>"` in its `200` body. A malformed
`wifi_list` is ignored the same way (§ Home Wi‑Fi networks, "Register:
`wifi_list`").

`push-from-bridge` may omit `mac` / `firmware` / `channels` and still replace
the snapshot.

### Response `200`

```json
{
  "ok": true,
  "mac": "aabbccddeeff",
  "bridgeid": "001788FFFE123456",
  "rev": 12,
  "product": "simple",
  "lights": 1,
  "rooms": 1,
  "scenes": 1,
  "snapshot": "stored"
}
```

`lights`, `rooms` and `scenes` count what the request carried. `snapshot` is
`"stored"` when the request's tree was saved, or `"kept"` when it had no lights
and the stored tree was kept (above). Older firmware ignores it.

`product` is included when `mac` is present. Without `mac`, `mac`, `rev`, and
`product` are omitted.

---

Round Display firmware sends `"product": "round"` and `channels: []` (the first
builds sent a placeholder `c1`; it is accepted and ignored). Simple-switch boards
send `"simple"` with GPIO channels. The product comes only from `product`, never
from `channels`.

---

## `GET /api/device/config?mac={mac}&rev={rev}&firmware={version}&ota_error={code}&net={rev}&wifi={id}&net_error={error}&rssi={dbm}&wifi_drops={n}&wifi_reason={code}&uptime={min}&tx_power={dbm}&tx_limit={dbm}&battery={percent}&boot={hex}&ap={id}&aps={list}&no_wifi={sec}`

Poll recipes. Does **not** return topology. Compare `rev` to NVS: if remote
`rev` is greater, **replace** the whole local set (channels, pages, recipes).
If local `rev` ≥ remote, do not write NVS.

### Request

```
GET /api/device/config?mac=aabbccddeeff&rev=11 HTTP/1.1
Host: hue.tineira.com
Authorization: Bearer hsw_…
```

`mac` is required (query). Same hex rules as register.

`rev` is optional: the recipe revision stored in NVS, a non-negative decimal
integer read at request time (`0` = nothing applied yet). The console records
it to show whether the switch runs the saved config
(`docs/archive/specs/config-sync.md`). Missing or malformed `rev` is ignored: no `400`,
and the response is always a full `200`.

`firmware` is the running `FIRMWARE_VERSION` (`major.minor.patch`). Simple
firmware ≥ 0.6.0 sends it on every poll. The console stores it as the switch's
firmware, as register does, so the switch list learns about an update without
waiting for a register. Missing or malformed: ignored, the stored value is kept.

`ota_error` is sent on the first poll after a failed update (§ `ota` below),
then dropped. Codes:

| Code | Meaning |
| --- | --- |
| `heap` | Not enough memory to start the download |
| `connect` | Could not open the connection (DNS, TCP, TLS) |
| `http` | The image URL answered non-200 |
| `size` | Length ≠ `ota.size`, or larger than the app slot |
| `write` | Flash write failed |
| `sha` | sha256 of the image ≠ `ota.sha256` |
| `boot` | The new image did not confirm itself; the bootloader went back to the previous slot |

Unknown codes are stored for display, never a `400`.

`net`, `wifi` and `net_error` (Simple ≥ 0.9.0, Round ≥ 0.11.0) carry the
switch's home Wi‑Fi list: the list revision it has applied, the credential it
is on now, and a failed list. They are described in § Home Wi‑Fi networks,
"Poll". A poll without `net` never gets `networks`.

#### Wi‑Fi report

`rssi`, `wifi_drops`, `wifi_reason`, `uptime`, `tx_power` and `tx_limit` tell
the console how the switch's Wi‑Fi is doing (contracts #121 and #123). Firmware
that has them sends them on every poll. They change nothing in the response.

| Parameter | Value | Meaning |
| --- | --- | --- |
| `rssi` | integer dBm, -127 to 0 | Signal of the access point the switch is joined to, read at poll time |
| `wifi_drops` | integer ≥ 0 | Wi‑Fi disconnects since the switch started, the first join not counted |
| `wifi_reason` | integer 0 to 255 | ESP-IDF `wifi_err_reason_t` of the last disconnect; omitted when there was none since start |
| `uptime` | integer minutes ≥ 0 | Minutes since the switch started; a smaller value than the last poll's means it restarted |
| `tx_power` | dBm, 0 to 30, up to two decimals | The transmit power cap in use, sent while on a network (Round 0.18.0: 8.5, 14 or 20) |
| `tx_limit` | dBm, 0 to 30, up to two decimals | The most the switch transmits on battery after it learned that more makes it drop; omitted while it has no such limit |

A missing or malformed value is ignored, never a `400`. A poll that carries a
valid `rssi`, `wifi_drops` or `uptime` is a report: the console stores its six
values (a missing or malformed one as none) and the time, replacing the last
report on the switch's row; the history below keeps every one. A poll with none
of the three keeps the stored report. `wifi_reason`
alone is not a report. The Switches page shows the last report in the switch's
ⓘ details, and nothing for a switch that never sent one.

Per switch and hour, for 30 days, the console also keeps the highest `tx_power` reported and
the lowest `tx_limit` (none when no poll of the hour carried one). A report
without `tx_power` adds nothing to that history, and a failure to store it
never fails the poll. Like the access point history below, it is deleted with
the switch and cleared when the switch registers on another Bridge.

#### Check-in history

The console keeps every accepted poll (`200` or `204`) for 30 days, with all
the telemetry it carried: `firmware`, `boot`, `uptime`, `rssi`, `wifi_drops`,
`wifi_reason`, `tx_power`, `tx_limit`, `ap` with `aps` and `no_wifi`, and
`battery`, plus when it came and when the next one was due. A value the poll
did not carry, or that was malformed, is stored as none, never as the one
before. One rule for all of it: a reading added to the poll is added here.

It asks nothing new of the switch, which does not check in more often for it: a
row every 30 s while the console is open, every 30 min otherwise. A poll less
than 5 s after the last one stored is answered but not kept. A failure to
store it never fails the poll. It is deleted with the switch and cleared when
the switch registers on another Bridge. A switch's row on the Wi‑Fi networks
page draws it (`GET /api/switches/{mac}/reports`, below).

#### Battery

`battery` is the switch's battery level in percent, an integer 0 to 100
(contract #126; Round ≥ 0.21.0): the same level the switch uses for its own
low-battery sign. It changes nothing in the response.

- The switch leaves it out when it reads no battery, or while a computer is
  connected over USB (the reading is too high while the battery charges).
- The switch cannot detect a plain charger. On one the level can read too high,
  and a switch with no battery can report 100.
- **Each poll replaces the stored level.** A missing or malformed value is
  stored as none, never a `400`. The levels before it are in the check-in history.

The Switches page shows it in the Round's icon, on the tab at 20% or less, and
in the switch's ⓘ details, and names it for a switch that went offline at 20%
or less. A switch without a level shows nothing about a battery.

#### Access points

`boot`, `ap`, `aps` and `no_wifi` tell the console which access point the
switch is on and how long it spent on each (contract #124). Firmware that has
them sends them on every poll, with the Wi‑Fi report. They change nothing in
the response, except that `boot` decides whether it carries `restart` (§ `restart`
below).

| Parameter | Value | Meaning |
| --- | --- | --- |
| `boot` | 8 lowercase hex characters | Random number chosen at each start. The totals below count from that start; a new value means they began again |
| `ap` | 6 lowercase hex characters | The access point the switch is on now: the last three bytes of its BSSID. Omitted while not joined |
| `aps` | up to 6 items `<ap>.<seconds>.<sum>`, separated by commas | Per access point since the start: whole seconds joined to it, and the sum over those seconds of the signal's absolute value in dBm (average signal = -sum / seconds). Left out until some access point has one whole second |
| `no_wifi` | integer seconds ≥ 0 | Every other second since the start: the switch was not joined, the first join included |

- **Joined means having an IP address.** Every second since the start is either
  on an access point or in `no_wifi`, so the totals add up to the up time.
  Erasing the switch over USB (`HUECLR`) also changes `boot` and starts the
  totals from zero, without a restart: they can then add up to less than
  `uptime`. The console never compares the two.
  `boot` and `no_wifi` without `aps` is a valid report. The first few seconds
  after a join may wait for the first signal reading before they are counted.
- **Known limit: a long outage is not reported.** A switch restarts itself
  after 60 minutes without a network, once per outage, and the `no_wifi` it had
  not reported is lost with the old start. The time without Wi‑Fi that the
  console shows is what the switch reported, and can be less than the real one.
- **Never the full BSSID.** Public databases map full BSSIDs to places. Three
  bytes tell the access points of one home apart.
- **More than six access points in one start:** the switch keeps the current
  one and the five with the most time. It **moves** the whole seconds and sum
  of the one it lets go to a total sent as the item `other.<seconds>.<sum>` (a
  seventh item, only when it has any), and removes its own item. If the switch
  joins that access point again, its item starts again from zero; its earlier
  time stays in `other`. The sum of every item's seconds plus `no_wifi`
  therefore never goes down within one start.
- **Validation.** `aps` and `no_wifi` count only together with a valid `boot`.
  A malformed value is ignored as a whole, never a `400`: a wrong or repeated
  item makes the whole `aps` malformed, and so does a `sum` above
  `seconds` × 127, which valid firmware never sends. A `sum` can pass 2^32 on
  a switch that runs for a year: keep it in 64 bits.

The values are running totals, so a lost poll loses nothing and a repeated one
adds nothing. What the console counts from a report:

- Same `boot`: the totals minus the last ones. Another `boot`: the whole totals.
- When an access point's item is gone or lower, the seconds it had were counted
  already, so they come off what `other` grew by.
- Lower totals under the same `boot` add nothing. Within 2 minutes of the last
  report they are an older request that came late and are ignored; later, they
  become the new base.
- A switch never adds more time than passed since its time was last counted
  (with 2 minutes of room for network delay, not renewed per report). More than
  that is scaled down, keeping the shares. A switch's first report adds a day
  at most.
- One hour of one switch keeps at most 16 access points apart; the time on
  others goes to `other`.
- A failure to store any of this never fails the poll.

The console keeps the seconds and the signal sum per switch, hour and access
point for 30 days. Time is counted in the hour in which it is reported. The
history is deleted with the switch, and cleared when the switch registers on
another Bridge. The Wi‑Fi networks page shows it in the **Switches** table: the
**Access point** column has the one of the last report, and a switch's row
opens in place to its share of time and its signal on each access point over
the time chosen. **Access points over time**, under the table, shows the same
for the whole home. The row of a switch that never sent these says so.

### Response `204`

When the request carries `rev` and it equals the revision the console would
serve, the response is `204 No Content` with no body. Keep NVS; there is
nothing to parse.

Exception: while the switch has an update offered (`ota` below), the answer is
a full `200` even when `rev` matches. Read `ota` whatever the `rev`; the rest of
the body follows the usual rule (NVS is written only when remote `rev` is
greater).

Likewise, a poll that carries `net` gets a full `200` when the console has a
`networks` list for it (§ Home Wi‑Fi networks, "Poll"), even when `rev`
matches. NVS recipes still follow the `rev` rule.

A poll from a switch whose owner asked for a restart gets a full `200` with
`restart` (§ `restart` below), even when `rev` matches.

A `rev` **greater** than the console's means the switch holds a config from a
console state that no longer exists (e.g. after a database restore). If the
console has a config for that switch, it moves its `rev` past the switch's and
answers `200`, so the console's config replaces NVS. If it has none, it leaves
`rev` alone and the switch keeps NVS.

### `X-Poll-Sec`

Every `200` and `204` carries the header `X-Poll-Sec: <seconds>`, the delay
until the next poll. A `200` body also carries `"pollSec"` with the same value
(for logs; firmware reads the header). The console decides the value; today it
is 30 s while the switch has no config, while its owner has the Switches page
open (or saved in the last 15 min), while its owner has the Wi‑Fi networks page
of the switch's Bridge open (the same 15-minute window, set by
`POST /api/bridges/{bridgeid}/networks/sync`), and while the switch is behind.

Otherwise the switch is idle, and its poll lands on a shared 30-minute slot
(UTC :00 and :30) at a fixed offset of 0–59 s that the console derives from
its MAC: the value is the number of seconds until that time, rounded up,
skipping a slot less than 30 s away (so 31–1830 s: a slot exactly 30 s away
gets 31, one second late, so an idle value is never the fast 30). Every switch then polls within the same
minute, and the console's database wakes once per slot instead of once per
switch. Each response recomputes the delay from the console's clock, so the
board needs no clock of its own and its timer drift never adds up. Firmware
schedules the next poll the value's seconds after this one, as before. (Idle
was a flat 900 s until 2026-12, and 300 s before the multi-user accounts
change.) An idle switch picks up the fast poll only at its next check-in.

### Response `200`

Simple switch (firmware ≥ 0.3.0):

```json
{
  "rev": 12,
  "product": "simple",
  "channels": [
    {
      "id": "d0",
      "kind": "maintained",
      "group": {
        "rtype": "room",
        "rid": "11111111-2222-3333-4444-555555555555",
        "groupedLightRid": "66666666-7777-8888-9999-000000000000"
      }
    },
    {
      "id": "d1",
      "kind": "maintained",
      "flip": "toggle",
      "group": {
        "rtype": "room",
        "rid": "11111111-2222-3333-4444-555555555555",
        "groupedLightRid": "66666666-7777-8888-9999-000000000000"
      }
    },
    {
      "id": "boot",
      "kind": "momentary",
      "group": {
        "rtype": "room",
        "rid": "11111111-2222-3333-4444-555555555555",
        "groupedLightRid": "66666666-7777-8888-9999-000000000000"
      }
    }
  ],
  "recipes": [
    {
      "channelId": "d0",
      "event": "on",
      "action": "on",
      "target": { "rtype": "grouped_light", "rid": "66666666-7777-8888-9999-000000000000" }
    },
    {
      "channelId": "d0",
      "event": "off",
      "action": "off",
      "target": { "rtype": "grouped_light", "rid": "66666666-7777-8888-9999-000000000000" }
    },
    {
      "channelId": "d0",
      "event": "double_click",
      "action": "recall_scene",
      "targets": [
        { "rtype": "scene", "rid": "99999999-aaaa-bbbb-cccc-dddddddddddd", "name": "Relax" }
      ]
    },
    {
      "channelId": "d1",
      "event": "on",
      "action": "toggle",
      "target": { "rtype": "grouped_light", "rid": "66666666-7777-8888-9999-000000000000" }
    },
    {
      "channelId": "d1",
      "event": "off",
      "action": "toggle",
      "target": { "rtype": "grouped_light", "rid": "66666666-7777-8888-9999-000000000000" }
    },
    {
      "channelId": "boot",
      "event": "short",
      "action": "toggle",
      "target": { "rtype": "light", "rid": "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" }
    }
  ]
}
```

- `channels[]` lists only the channels the user configured. A pin that is not
  listed does nothing. `kind` is `maintained` (wall switch) or `momentary`
  (push button); the user picks it, not the firmware.
- `flip` (`maintained` only) is `"toggle"` when each flip of the lever toggles
  the target, whichever way it moves (`docs/archive/specs/toggle-on-flip.md`). A wall
  switch in set mode (closed = on, open = off) leaves the field out, so its
  payload is the same as before the field existed. Firmware treats a missing
  or unknown `flip` as set mode. Toggle-mode timing is in
  `docs/definitions.md` → "What the firmware must do (Simple)".
- The console **derives** the recipes from each channel: a wall switch gets
  `on` → `on` + `off` → `off` on its target (set mode) or `on` → `toggle` +
  `off` → `toggle` (toggle mode) and, if it has scenes, `double_click` →
  `recall_scene`; a push button gets `short` → `toggle` plus its `double_click`
  and `hold` actions, when set.
  With no `hold` recipe, BOOT's 3 s long press re-pairs with the Bridge; with
  one, the button never re-pairs (only USB install does).
- A scene list is `targets[]` (1–8 scenes, same rules as Round §8.1: cycle from
  the last scene this channel set, wrap, start at the first when there is none;
  an `off` on the channel clears the last scene; skip scenes that return 404).
- Empty assignment: `{ "rev": 7, "product": "simple", "channels": [], "recipes": [] }`.

Simple firmware older than 0.3.0 gets `{ "rev": 12, "recipes": [] }`: it
cannot run channel settings, so it does nothing until it is reflashed. Its
old per-slot recipes were deleted when the console moved to channel types
(`docs/archive/specs/simple-channel-types.md`).

If the board is a Round Display (`product: "round"`), the payload is instead:

```json
{
  "rev": 12,
  "product": "round",
  "pageSwipeAxis": "horizontal",
  "screenTimeoutSec": 30,
  "pages": [
    {
      "id": "p1",
      "name": "Living",
      "theme": "ember",
      "face": "classic",
      "group": {
        "rtype": "room",
        "rid": "…",
        "groupedLightRid": "…"
      },
      "dim": { "mode": "group", "rid": "…" }
    }
  ],
  "recipes": [
    {
      "pageId": "p1",
      "event": "short",
      "action": "recall_scene",
      "targets": [
        { "rtype": "scene", "rid": "…", "name": "Relax" }
      ]
    },
    {
      "pageId": "p1",
      "event": "double_click",
      "action": "off",
      "target": { "rtype": "grouped_light", "rid": "…" }
    }
  ]
}
```

`pages[].face` is `"classic"` or `"fill"` (`docs/round-pages.md`, Page face
and §6.6). The console always sends it, `"classic"` when the page has none; a
firmware treats a missing or unknown value as `"classic"`, and Round 0.7.0 or
older ignores it. If any page is `"fill"`, `pageSwipeAxis` is `"horizontal"`:
the console never saves `"vertical"` with a Fill page and sends `"horizontal"`
in that case whatever is stored (`docs/round-pages.md` rule 26).

`pages[].group` is the room or zone. `pages[].dim` is `null` (no ring),
`{ "mode": "group", "rid" }` (the page's `grouped_light`), or
`{ "mode": "lights", "rids": ["…"] }` (the page's child lights: both of them on a page
with two lights, also when its double tap cycles scenes). There is no
`dimTarget`.

`pages[].name` is UTF-8 (NFC), at most 12 characters: ASCII plus the letters
the Round's 5×7 font can draw (ñ, á, é, í, ó, ú, ü, ç, ¿, ¡, …; the list is in
`docs/archive/specs/round-accented-names.md` §2). Scene `name`s in
`targets[]` are the Hue names as they are. Round firmware ≥ 0.6.5 keeps those
letters and folds anything else to the plain letter or drops it. Older Round
firmware folds every name to ASCII itself.

Limits the Round firmware relies on, and the console never exceeds: at most
**6 pages**, at most **2** `dim.rids` (the page's child lights), and at
most 18 recipes (6 pages × 3) from Round 0.17.0; below it, at most 12 (that
firmware keeps 16). Anything past a limit is dropped
on the board without an error, so a console change that raises one needs a
spec and a firmware release first.

#### Two lights on one page

A Round page can control two lights, one on each side
(`docs/round-pages.md` §8.3). The console picks how the poll writes it from the
`firmware` in the poll. A `firmware` that is missing or not
`major.minor.patch` counts as none, and then the last stored version decides.
With no version at all, the switch gets the old shape.

| Round firmware | Page with two lights |
| --- | --- |
| Below 0.17.0, or not known (old shape) | `short` = left light, `double_click` = right light, each with a `target`. The page's own double tap is not sent |
| 0.17.0 or later (new shape) | `left`, `right`, and `double_click` if set |

The new shape, with the double tap set to turn both lights off:

```json
"recipes": [
  { "pageId": "p1", "event": "left", "action": "toggle", "target": { "rtype": "light", "rid": "light-a" } },
  { "pageId": "p1", "event": "right", "action": "toggle", "target": { "rtype": "light", "rid": "light-b" } },
  {
    "pageId": "p1",
    "event": "double_click",
    "action": "off",
    "targets": [
      { "rtype": "light", "rid": "light-a" },
      { "rtype": "light", "rid": "light-b" }
    ]
  }
]
```

A two-light page saved before `left` and `right` existed (`short` and
`double_click` on two different lights, each `toggle`, `on` or `off`) goes to
new firmware as `left` and `right`, both `toggle`, and to older firmware
exactly as stored. Pages with one target, `pages[]` and `dim` are the same in
both shapes.

**`rev` after an update or a downgrade.** A switch replaces its recipes only
when the console's `rev` is higher than its own, so the console stores which
shape each Round's current `rev` stands for (every Round starts as old). On
each poll, before it reads the pages and compares `rev`, it works out the shape
for that switch; if it is not the stored one, it raises `rev` by 1 and stores
the new shape, in one statement. Two polls at the same time raise it once, and
both answer with the raised `rev`. A register does not change the shape and
never lowers `rev`. The rule for a switch with a higher `rev` (§ Response
`204`) runs after this step. For a switch at `rev` 12 on 0.16.0:

| Poll | Answer |
| --- | --- |
| `rev=12&firmware=0.16.0` | `204` |
| `rev=12&firmware=0.17.0` (first poll after the update) | `200`, `rev` 13, new shape |
| `rev=13&firmware=0.17.0` | `204` |
| `rev=13&firmware=0.16.0` (after a downgrade) | `200`, `rev` 14, old shape |

A Simple switch runs at most 7 channels and 21 recipes (3 per channel).

Unknown MAC for this key’s account: `404`.

| Recipe field | Values |
| --- | --- |
| `event` | Simple: `on` \| `off` \| `double_click` (maintained) or `short` \| `double_click` \| `hold` (momentary). Round: `short` \| `double_click`, and from 0.17.0 `left` \| `right` |
| `action` | `on` \| `off` \| `recall_scene` \| `toggle` \| `dim` (Simple `hold` only, firmware ≥ 0.4.0) |
| `target` | `{ rtype: light \| grouped_light, rid }` for `on` / `off` / `toggle` / `dim`, except `double_click` on a page with `left` and `right` |
| `targets[]` | 1–8 `{ rtype: scene, rid, name }` for `recall_scene`; exactly 2 `{ rtype: light, rid }`, in any order, for `on` / `off` / `toggle` of `double_click` on a page with `left` and `right` |

A wall switch's and a push button's `double_click` are always a scene list.
A push button's `hold` is `off` on the group's `grouped_light` (only when the
click target is one light) or `dim`: ramp the target with Clip v2
`dimming_delta` up and down in a cycle while held, `stop` on release
(`docs/archive/specs/simple-dim-cycle.md` §2.2). Simple 0.3.x drops a `dim` recipe and
keeps the rest, so its hold does nothing (BOOT still re-pairs).

### `ota` (Simple firmware ≥ 0.6.0, Round firmware ≥ 0.6.0)

Present only when the switch's owner offered an update on Switches
(`docs/archive/specs/ota.md`):

```json
"ota": {
  "version": "0.6.1",
  "url": "/firmware/simple/0.6.1/firmware.bin",
  "sha256": "9f2c…",
  "size": 1234567
}
```

- The offer is always the product's current release: one an admin made current
  in `/admin`, never an upload still waiting there. The console sends it only
  while the switch reports a different `firmware`, and drops it once the switch
  reports that version.
- The console never sends a release below the home Wi-Fi feature version
  (Simple 0.9.0, Round 0.11.0) to a switch that reports that version or later,
  or that holds a Wi-Fi key (`wifi_pk` or a pending one): once the feature
  release confirms, it erases the Wi-Fi driver's stored network, and an older
  release reads only that copy, so the switch would come back with no network.
  The poll then has no `ota` field, as with any other absent offer; no new field
  or error code is involved.
- `url` is a path. Resolve it against the console URL in NVS, so the download
  uses the same scheme, host and TLS trust as this poll.
- The download answers `200` with `Content-Length` equal to `size`, never
  chunked: every shipped firmware stops with `size` when the length is missing.
- It is the app image (`firmware.bin`) only: write it to the inactive OTA slot,
  check `size` and sha256 before making it bootable, never erase NVS.
- Apply only when `ota.version` ≠ `FIRMWARE_VERSION`. Absent `ota` means no
  offer, never "remove firmware".
- On failure, report `ota_error` on the next poll and retry the same offer at
  most once an hour; after `size` or `sha`, not until reboot.
- The new image confirms itself after its first successful poll (`200` or
  `204`). If it restarts before that, the bootloader returns to the old slot,
  which reports `ota_error=boot`.

### `restart` (Simple firmware ≥ 0.12.0, Round firmware ≥ 0.20.0)

Present only when the switch's owner asked for a restart on Switches (contract
#125):

```json
"restart": { "boot": "9f2c01ab" }
```

- `boot` is the value this poll sent: the start the restart was asked for. The
  switch restarts only when it equals its own current `boot`, so a repeated or
  late answer can never restart it twice.
- The console sends it on every poll of that start until the switch polls with
  another `boot`, which closes the request as done, whatever made the switch
  start again (`HUECLR` also changes `boot`, so erasing it over USB closes the
  request too, without a restart). A poll without a valid `boot` never gets `restart` and closes nothing.
  Firmware older than the versions above, reported by the poll or stored from
  register, drops the request.
- Finish first what is being done: a press, a request to the Bridge, writing a
  new `rev` or `networks`. Then restart. Nothing is erased.
- With `ota` in the same answer: a switch that starts that update ignores
  `restart`, since the update restarts it. A switch that is not going to try the
  update now (it waits out its hour, or a restart after `size` or `sha`) does
  restart.
- A new image confirms itself before it restarts for this, or the bootloader
  would go back to the previous one.

Poll cadence (firmware):

- At boot and after re-pairing: poll now.
- After a `200` or `204`: wait `X-Poll-Sec`, clamped to 30–3600 s. When the
  header is missing (older console): no recipes in NVS → about 1 minute;
  recipes → every 1 hour.
- After replacing NVS with a new `rev`: poll once more right away, reporting
  the new `rev` (a confirmation; the answer is `204`). Not after keeping NVS or
  a parse failure.
- After `401`: wait 3600 s.
- No answer, a `5xx`, `408` or `429`: Round from 0.18.0 retries after 60 s,
  doubling up to its normal interval, counted from the end of the failed poll
  (a failed first poll after a restart no longer waits the full hour); it does
  not read `Retry-After`. Older firmware and Simple keep their normal interval.
- Other errors: retry at the normal interval.

GPIO never waits on this GET.

---

## Home Wi‑Fi networks (Simple ≥ 0.9.0, Round ≥ 0.11.0)

A switch holds up to three home networks, each a **role**: `primary`
(required), `secondary` (optional, a home that needs two networks) and `backup`
(the owner's phone hotspot, joined only after every home network has failed
for a while). The owner can **prepare a change** of the primary's or the
secondary's password (or SSID) from the console: every switch receives the new
credential as `next` while it keeps the current one, and moves to it by itself
once the router changes. Networks belong to a home, which in this console is a
Bridge: the switches registered on one `bridgeid` share them.

The console never holds a readable password. The browser seals each password to
one switch's key (§ "Sealed format v1"); the console stores SSIDs and those
sealed blobs only, and drops a blob when the change it carries is promoted or
cancelled. Passwords set over USB (Improv, `HUENET`, `usb-protocol.md`) never
reach the console.

Firmware that carries this feature: **Simple 0.9.0** and **Round 0.11.0** and
later. Older firmware sends no `wifi_pk` and no `net`: it never gets
`networks`, and the console's pages say it needs a newer firmware.

Simple 0.9.0 and Round 0.11.0 and later apply `networks` only from a console
reached over `https://`. A board whose console URL is plain `http://` (a LAN console, local
dev) never applies `networks` from it; its networks come over USB only.

### Credentials and ids

A switch keeps its list in its own NVS (namespace `wifi`, `usb-protocol.md`).
Each credential has:

| Field | Value |
| --- | --- |
| `id` | 1–8 characters `[a-z0-9]`, unique on the switch, never reused |
| `role` | `primary`, `secondary` or `backup` |
| `next` | `true` for a prepared change of that role, else `false`. At most one current and one `next` per role; `backup` is never `next` |
| `ssid` | 1–32 bytes, UTF-8, sent as raw UTF-8 in JSON |
| password | 0–64 bytes; never leaves the board, never sent to the console |

**Two sources of ids, which never collide:**

- Ids that start with `u` are written by the board over USB, from a counter in
  NVS `wifi` `last`: `u` followed by the counter in decimal (`u1`, `u2`, …,
  at most `u9999999`; past it a USB write answers `HUEERR nvs`). Each USB
  write takes the next value; a value is never reused. Improv `0x01` writes
  the `primary`; `HUENET` writes the `secondary` or the `backup`. A USB write
  replaces that role's current credential and erases that role's `next`, and
  **sets `nrev` to `0`**.
- The console's ids never start with `u`. It writes them only through
  `networks` in the poll.

**Migration.** On the first boot of firmware with this feature (and on every
boot while the Wi‑Fi driver still holds a stored network), the switch copies the
driver's stored network into the list as the current `primary`. This is a USB
write of the `primary`: it replaces the current `primary`, erases its `next`,
takes a new `u` id (`u1` on a board that never had one) and sets `nrev` to `0`.
Then it erases the driver's copy, except while a freshly installed OTA image
waits for its confirmation (it erases it after `otaConfirm()`, so a rollback
still finds its network). A board without a stored network has an empty list
until Improv.

`HUECLR` erases the namespace, counter included (`usb-protocol.md`): after it
the board has a new key and an empty list. The console sees a different key (a
`"key"` conflict) until Setup pins the new one (§ "Switch Wi‑Fi key", Pins).

### Switch Wi‑Fi key

Each board has an X25519 key pair. The private key never leaves NVS `wifi`
`sk`; it survives OTA, reflash and power cuts, and `HUECLR` erases it. The
public key is `wifi_pk` in register and `HUEPUB` over USB: 32 bytes, base64url
without padding, 43 characters.

For each switch the console keeps at most one key it can vouch for, and at
most one key it cannot (pending), scoped to the account and the MAC. `key` is
the key the console holds:

| `key` | Meaning | Sealing |
| --- | --- | --- |
| `confirmed` | Setup read this key over USB (`HUEPUB`) and pinned it (`PUT /api/switches/{mac}/wifi-key`, signed in). Each pin is recorded in the account's audit log | Yes, unless in conflict |
| `trusted` | Trust on first use, only for a switch that was already registered when the console first deployed this feature: its first `wifi_pk`, accepted only when it comes from the device key that switch used at that moment. One use: any later key needs Setup | Yes, unless in conflict |
| `pending` | The console holds no key, but has seen one it cannot vouch for: the first key of any other switch (a new switch, or a switch whose first key came from another device key). Setup confirms it | No |
| `none` | No `wifi_pk` seen yet (older firmware, or not updated yet) | No |

A different `wifi_pk` against a held key leaves `key` unchanged, sets
`conflict: "key"` and stores the new key as pending, with the device key that
sent it. A second different key while one is pending adds its device key to
the recorded set, so Block revokes all of them. The unusual-key alert shows
when `conflict` is not null or `key` is `pending`.

The browser gets a switch's `wifi_pk` for sealing only when `key` is
`confirmed` or `trusted`, there is no conflict and no pending key, and the
switch is not Blocked. A pin works whether or not the switch has registered
yet: a register whose `wifi_pk` equals the pin is `confirmed` at once.

**Pinned device key.** The pinned device key is set when the key is accepted
(`trusted`: the row's `api_key_id` at the schema change) or by the first
register after a pin that carries the pinned `wifi_pk` (`confirmed`), and it is
replaced only by a pin or by Link to console. Later registers never change it.
A conflict clears by itself (exit 3 below) only on a register from this key.
After a relink the pinned key is the new one.

**Fingerprint.** Setup and the console show a key as its fingerprint: the first
8 bytes of SHA-256 over the 32 raw `wifi_pk` bytes, lowercase hex, in 4 groups
of 4 separated by spaces (`3f9a 0c21 77be 5d04`).

**Low-order keys.** A `wifi_pk` that is a low-order X25519 point (the list
libsodium refuses: 0, 1, the two points of order 8, p − 1, p and p + 1, with or
without bit 255 set) is never accepted, at register or at a pin.

**Pins.** Setup's pin (`PUT /api/switches/{mac}/wifi-key`) is written together
with its audit row. A pin of a key different from the one held voids the old
identity. Usually the board ran `HUECLR`, which erases its key and its networks;
Simple 0.9.0 also makes a new key when it cannot read the stored one, and then
keeps its networks, so the networks the console sent must be re-entered (Simple
0.9.1 and later never replace a key they cannot read). Voiding means: the
switch's `u` rows are deleted, the `u` counter the console recorded for it is
reset (§ "Register: `wifi_list`"), and every console item of that switch,
delivered or not, is dropped and marked "re-enter the password"; the
credential the switch reported in `wifi` is forgotten until its next poll. A
pin of the same key (Detect) changes no row and keeps the counter. A pin ends a conflict
(exit 1 below), but it ends a Block only when Setup sends it from Link to
console (`link: true`).

**Conflicts.** Once the console holds a key for a MAC, any of these raises a
conflict, and the console records the device key that sent it:

- a register with a different `wifi_pk` (`conflict: "key"`);
- a register without `wifi_pk` (`conflict: "firmware"`);
- a register or poll that reports a `firmware` below the feature version above
  (`"firmware"`);
- a poll without `net` (`"firmware"`).

A `"key"` conflict stays `"key"` whatever follows. (The real board is still
there with its key, so another board on the same MAC and account is a stolen
device key or a rollback.) While a switch has a conflict or a pending key, the
console sends it no `networks` (it gets no list changes, so no new sealed
items). A conflict ends only in one of these ways:

1. **Setup confirms** the board's key over USB (pin). The pinned key becomes
   the switch's `confirmed` key; the pending key and the conflict go.
2. **Block** (signed in): revokes every device key that raised the conflict
   and every device key that sent a pending key, and marks the switch Blocked.
   The response names every switch on the revoked keys; they lose their key
   too.
3. **By itself**, for a `"firmware"` conflict: a later register from the
   pinned device key with the same `wifi_pk` and a supported firmware clears
   it. For a `confirmed` key at once. For a `trusted` key only once 2 hours
   have passed since the last conflicting register or poll: it is evaluated at
   the first poll or read at least 2 hours after that signal, provided the
   qualifying register already happened.
4. **Dismiss** (signed in), for a `confirmed` key, clears a `"firmware"`
   conflict.

A `"key"` conflict never clears without 1 or 2.

**Blocked.** A Blocked switch keeps its recipes, pages, label and networks.
Its device keys are revoked, so the board gets `401` (§ Auth) and keeps running
its NVS recipes with its buttons and the Bridge. A Blocked switch stays Blocked
when another live key of the account registers or polls that MAC: those calls
get `401` too. Only Setup's Link to console unblocks it (its pin with
`link: true`, then a new device key). `DELETE /api/switches/{mac}` is refused
while it is Blocked (`409 switch_blocked`), so removing it can't end the
Block.

### Register: `wifi_list`

`wifi_list` is the switch's applied list, in any order, without passwords:

```json
"wifi_list": [
  { "id": "u1", "role": "primary", "next": false, "ssid": "Casa" },
  { "id": "c4", "role": "primary", "next": true,  "ssid": "Casa" },
  { "id": "u2", "role": "backup",  "next": false, "ssid": "Tomas’s iPhone" }
]
```

- At most 8 items, ids unique, fields as in "Credentials and ids". A dropped
  credential the board keeps (§ "Applying `networks`") is **not** listed.
- The console reads only the `u` ids from it, and keeps, per switch, the
  highest `u` counter it has recorded (rows it dropped since included):
  - A `u` item **creates** a row only when its counter is higher than that. A
    new current `u` item replaces the console's current row of that role on
    that switch (a USB write wins, design invariant 9). An item at or below the
    recorded counter with no row is ignored, so a promotion or a removal is
    never undone by a register.
  - A `u` row that the latest `wifi_list` no longer lists is deleted (a USB
    write removed or replaced it).
  - Console-id rows are never deleted by a register; in particular a console
    `next` stays. When a console `next` the switch had received is missing
    from the list (a USB write erased the board's `next` of a role), the
    console marks it not received and delivers the prepared change again
    (with `sealed`): the change is still the owner's, and a promotion does not
    count that switch as holding it until it applies it again.
  - A Setup pin of a **different** key resets the recorded counter for that
    switch (`HUECLR` erases the key, and the board counts from `u1` again). A
    pin of the same key keeps it, so a register carrying an old list can never
    bring back a `u` row the console dropped.
- Only the switch's **pinned device key** (§ "Switch Wi‑Fi key") changes its
  rows, and only while its key is usable (`confirmed` or `trusted`, no conflict,
  no pending key, not Blocked). A `wifi_list` from any other device key of the
  account is ignored; the key's conflict signals still apply.
- When that changes the console's rows, it bumps the switch's list revision, so
  the next poll carries a list that includes the board's `u` ids.
- The console keeps the last `wifi_list` of each switch for diagnostics only;
  it never rebuilds rows from it.
- A malformed `wifi_list` is ignored: the register succeeds as if it had no
  `wifi_list`, answers `"wifi_list_error": "<field message>"` in its `200`
  body, and the console records the error for the switch. A firmware bug
  never takes a switch off the console.

Firmware sends `wifi_list` on every register, and **registers again after any
USB write** (Improv `0x01`, `HUENET`) before its next poll, so the console
learns the new `u` id before it sends a list.

### Poll

Query parameters, added to `GET /api/device/config`:

| Parameter | Value |
| --- | --- |
| `net` | The list revision the switch has applied (NVS `wifi` `nrev`), a non-negative decimal integer of 1 to 9 digits. `0` = none (a fresh board, or after any USB write). Firmware with this feature always sends it. The console never serves a revision above 999999999: it moves past a greater `net` (below) only up to 900000000, and answers a `net` above that with its own revision. Present but invalid (10 or more digits, or not a number): ignored, never a `400`. The console stores nothing from that poll's `net`, `wifi` and `net_error`, sends no `networks`, and does not count it as a poll without `net` (no conflict) |
| `wifi` | The `id` of the credential the switch is on now. The console records it, and when it changed (`net_in_use_since`) |
| `net_error` | Sent on the first poll after a list failed to apply, then dropped (like `ota_error`): `open:<id>`, `missing:<id>` or `list` (below). Unknown values are stored for display, never a `400` |

`net`, `wifi` and `net_error` count only on a poll from the switch's pinned
device key while its key is usable; from any other device key of the account
they are ignored (its conflict signals, such as a missing `net`, still apply),
and that poll never gets `networks`.

Response field `networks`, present only when **all** of these hold:

- the poll carries `net`;
- the console has a list for this switch and its revision differs from `net`
  (either way: a `net` greater than the console's, after a database restore,
  makes the console move its revision past it);
- the switch has a `confirmed` or `trusted` key, no conflict, and is not
  Blocked;
- the poll comes from the switch's pinned device key.

Then a poll that would be a `204` is a `200` (as with `ota`). The rest of the
body follows the usual `rev` rule. A failure of the Wi‑Fi part (a busy or
failed store) never fails the poll: the console answers the config without
`networks`, so an OTA image still gets the `200` or `204` it confirms itself
on. (A Blocked switch still gets `401`.)

```json
"networks": {
  "rev": 7,
  "items": [
    { "id": "u1", "role": "primary", "next": false, "ssid": "Casa" },
    { "id": "c4", "role": "primary", "next": true,  "ssid": "Casa", "sealed": "AQ…" },
    { "id": "u2", "role": "backup",  "next": false, "ssid": "Tomas’s iPhone" }
  ]
}
```

- `rev` is this switch's list revision: a positive integer that only grows.
- `items` is the whole list. It always has a current `primary`; the console
  never sends a list without one.
- `sealed` (§ "Sealed format v1") is present on an item while the console
  still holds a blob for that switch: always on an id the switch does not hold
  yet. A switch that holds the id ignores it.
- SSIDs are raw UTF-8 in the JSON. A JSON parser decodes `\u` escapes if a
  sender used them (test with a curly apostrophe, `Tomas’s iPhone`).

### Applying `networks` (firmware)

Check the whole list first, then apply it, or apply none of it:

1. **Check.** The list is rejected with `list` when an item is malformed (id,
   role, `next`, SSID), ids repeat, a role has two current or two `next`
   items, `backup` is `next`, there is no current `primary`, or **an id the
   switch holds arrives with a different `role` or `ssid`**: a held id accepts
   only a change of `next`. An id the switch does not hold must carry `sealed`;
   if it doesn't, the list is rejected with `missing:<id>`, except a `u` id:
   the list is refused with `list` for a `u` id the switch does not hold
   (Simple 0.9.0 and later) and for any `u` id that carries `sealed`, held or
   not (Simple 0.9.1 and later). Only the board creates `u` ids, and the
   console never seals one.
2. **Open** every `sealed` item. If one fails (bad base64url, wrong length or
   version byte, all-zero X25519 result, GCM tag, length byte or padding), the
   list is rejected with `open:<id>`.
3. **Write and update**: new ids with their passwords, then the new `next` flag
   of held ids.
4. **Mark dropped** the ids the list no longer carries. A switch is never
   stranded by the list (design invariant 5): a dropped credential is **kept**,
   with a "dropped" mark stored in its NVS blob (it survives a reboot). It is
   not reported in `wifi_list`, and it is tried only after every listed
   credential of its role, never before a listed home credential. It is erased
   only after the switch has joined a **listed** credential of the **same
   role** that is a home role (`primary` or `secondary`); joining `backup`
   never counts. Whether a dropped `backup`, or a credential of a role the
   list no longer has at all, is ever erased is decided per firmware release.
5. Write `nrev` = `rev` **last**, and report it as `net` from the next poll.

A switch may hold up to **7** credentials: 5 listed (a current and a `next`
for `primary` and `secondary`, and a `backup`) and 2 kept after being dropped.

A power cut anywhere in 3–5 leaves either the old `nrev` (the next poll sends
the list again; held ids are kept) or the new one. The join logic accepts a
role that holds only a `next` credential.

On a rejection the switch keeps its whole previous list and `nrev`, sends
`net_error` on its next poll (the first failing item when several fail), and
does not try that same `rev` again; it applies the next list with a different
`rev`. It clears the pending `net_error` only after the poll that carried it
got a `2xx`; until then every poll carries it.

What the console does with `net_error`:

- `open:<id>` or `missing:<id>`: it drops the named item from that switch's
  list, marks it "re-enter the password" for the owner, and bumps the
  revision, so one bad blob never blocks the switch. Other items, and their
  blobs, are kept.
- `list`: it drops that switch's undelivered items (those with `sealed` that
  the switch has not applied yet) the same way, and bumps the revision.
  Delivered items, blobs included, the console's current rows and the
  switch's `u` rows are kept as they are: the `u` rows follow only the
  switch's next register (`wifi_list`).
- If dropping failed items leaves a switch without a current `primary`, the
  console sends it no list (it never sends one without a `primary`) and the
  switch shows "re-enter the password" for the primary.

### Promotion (console)

A prepared change is a `next` item with the same role on every switch of the
home that it was sealed for. Each switch keeps both credentials, current and
`next`, until the console **promotes** the change for the whole home:

- **By itself**, once every switch that received it (applied a `net` that
  carried it) reports `wifi` on it.
- **Finish** (signed in): at once, naming the switches that have not moved.
  Their old credential stays on the board until they join the new one (step 4
  above).

Promotion makes the `next` item current on every switch, drops each switch's
old current credential of that role, drops the `sealed` blobs of switches that
received it, and bumps each switch's revision. A switch that had not received it
gets it as current, still with `sealed` (still no readable password; this keeps
a straggler from being stranded), and the console drops that blob once the
switch reports `wifi` on it, or the network is removed or replaced.
**Cancel** removes the change from every switch, and is refused once any switch
has reported `wifi` on it.

### Sealed format v1

The browser seals one password for one switch, with WebCrypto:

| Step | Value |
| --- | --- |
| Ephemeral key | `esk`, `epk`: a fresh X25519 pair per blob |
| Shared secret | `shared` = X25519(`esk`, `wifi_pk`), 32 bytes. An all-zero result is rejected (the firmware fails with `open`; the browser does not seal) |
| Key | HKDF-SHA256, ikm `shared`, salt `epk ‖ wifi_pk` (64 bytes), info `"hue-wifi-v1" ‖ mac` (11 + 12 = 23 bytes), output 32 bytes |
| Cipher | AES-256-GCM, a random 12-byte nonce, 16-byte tag |
| AAD | `mac ‖ 0x00 ‖ role ‖ 0x00 ‖ ssid` |
| Plaintext | 65 bytes: `password ‖ 0x00 × (64 − len) ‖ len` |
| Blob | `0x01 ‖ epk (32) ‖ nonce (12) ‖ ciphertext (65) ‖ tag (16)` = **126 bytes** |
| `sealed` | base64url of the blob without padding: always **168 characters** |

- `mac` is the 12 lowercase hex characters as ASCII bytes (`aabbccddeeff`),
  the same in the HKDF info and in the AAD. `role` is the ASCII word
  (`primary`, `secondary`, `backup`). `ssid` is its raw UTF-8 bytes. `"hue-wifi-v1"`
  is ASCII.
- Plaintext: the password's bytes (0–64), then `0x00` bytes up to offset 63,
  then at **offset 64 (the last byte)** the password length `len` (0–64). Every
  blob has the same size whatever the password's length. The firmware rejects
  the blob when `len` > 64 or any pad byte is not `0x00`.
- The first byte is the format version; the firmware rejects any other value.
- base64url is RFC 4648 §5: `-` and `_` instead of `+` and `/`, no `=`
  padding. `wifi_pk` and `sealed` use it.
- The AAD binds the password to the switch, the role and the SSID: a blob
  moved to another switch, role or SSID fails to open.

Worked example: switch `aabbccddeeff`, role `primary`, SSID `Casa`, password
`hunter22` (8 bytes). The AAD is 12 + 1 + 7 + 1 + 4 = 25 bytes. The plaintext is
`hunter22`, 56 bytes `0x00`, then `0x08`: 65 bytes. The ciphertext is 65 bytes,
so the blob is 1 + 32 + 12 + 65 + 16 = 126 bytes, and `sealed` is 168
base64url characters. A 64-byte password gives the same sizes.

**Test vector.** The browser and both firmwares test these exact bytes. A real
blob uses a fresh `esk` and a random nonce; here both are fixed. Generated by a
script (not typed), which also opens the blob again:

<!-- sealed-test-vector:start -->
| Field | Value |
| --- | --- |
| board `sk` (X25519 private, hex) | `436c3f8ceecc416efefbbc15c07e2039831334ff4de955aecec2aab35fbef152` |
| `wifi_pk` | `lOA59w7_o7azx_RmYCZMbnZFfvrhYtovmzI0u4XEaXM` |
| fingerprint | 39a7 3127 de6e 947d |
| `esk` (hex) | `80d9463026b76c9690d01b2e85314e953905c200a5a50162abc5dbdb2b102fbf` |
| `epk` (hex) | `2165ab7dcf7fbafcdf78b532e840dad18a9a929779f94d14531095b66cd14114` |
| nonce (hex) | `000102030405060708090a0b` |
| `mac`, `role`, `ssid` | `aabbccddeeff`, `backup`, `Tomas’s iPhone` (U+2019, 3 bytes in UTF-8) |
| password | `hunter22` (8 bytes) |
| `shared` (hex) | `bc38aeb59599d8e8f70ee46dfb9b25ac82142c0166a4da0d835e5959ff6c2862` |
| HKDF salt (hex) | `2165ab7dcf7fbafcdf78b532e840dad18a9a929779f94d14531095b66cd1411494e039f70effa3b6b3c7f46660264c6e76457efae162da2f9b3234bb85c46973` |
| HKDF info (hex) | `6875652d776966692d7631616162626363646465656666` |
| `key` (hex) | `3c26f74b01aba70a71d47de7815643d4f2d5a1b1194b2686a9e004e5158690be` |
| AAD (hex, 36 bytes) | `616162626363646465656666006261636b757000546f6d6173e2809973206950686f6e65` |
| plaintext (hex, 65 bytes) | `68756e7465723232000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000008` |
| ciphertext (hex) | `107aa634bdf090bd10e986059297271da3f4d84786ea3715f29e7b5b78c73d34787c3e6f288aa46c8802660ae637ec1730cfdf019099e6c468d6da038f7491c76c` |
| tag (hex) | `16e452e59930d9a0cb28a8500decb144` |
| `sealed` | `ASFlq33Pf7r833i1MuhA2tGKmpKXeflNFFMQlbZs0UEUAAECAwQFBgcICQoLEHqmNL3wkL0Q6YYFkpcnHaP02EeG6jcV8p57W3jHPTR4fD5vKIqkbIgCZgrmN-wXMM_fAZCZ5sRo1toDj3SRx2wW5FLlmTDZoMsoqFAN7LFE` |
<!-- sealed-test-vector:end -->

### Human API for a Bridge's networks

Session cookie, scoped to the signed-in account and a Bridge it has (else
`404 not_found`). Firmware does not call these. Like every session request that
changes something, a write must come from the console's own pages
(`403 invalid_origin` otherwise; § "Human APIs").

| Method | Path | Body → result |
| --- | --- | --- |
| `GET` | `/api/bridges/{bridgeid}/networks` | The home's networks and its switches (below) |
| `POST` | `/api/bridges/{bridgeid}/networks/sync` | The Wi‑Fi networks page calls it every 30 s while visible: every switch on that Bridge polls fast (30 s) for 15 min. Returns the same body as `GET` |
| `POST` | `/api/bridges/{bridgeid}/networks` | `{ role, ssid, seals }`. A role the home has no network for: adds it as current. `primary` or `secondary` that has one: prepares a change (`next`). `409 change_pending` (a change is already prepared for the role), `409 use_replace` (`backup` that exists) |
| `PUT` | `/api/bridges/{bridgeid}/networks/backup` | `{ ssid, seals }`: replace the backup. `primary` and `secondary` answer `409 use_change`; `409 network_in_use` (with `switches`) when a switch that would get the new backup is on its current backup now |
| `PUT` | `/api/bridges/{bridgeid}/networks/{id}/seals` | `{ seals }`: add blobs for switches that lack one ("re-enter the password", a switch whose key became usable later). A switch whose new row would drop the credential it reports in `wifi` gets nothing and is listed in `in_use` (and `skipped`); the others are stored. A `primary` or `secondary` it is on may be replaced by the item (the firmware keeps the old one until it joins a listed one of that role); its `backup`, or its only credential of a role the item doesn't replace, may not |
| `DELETE` | `/api/bridges/{bridgeid}/networks/{role}/next` | Cancel the prepared change. `409 change_in_use` once any switch reported `wifi` on it; `409 no_change` |
| `POST` | `/api/bridges/{bridgeid}/networks/{role}/finish` | Promote now → `{ promoted: [mac…], not_moved: [mac…] }`. `409 no_change` |
| `DELETE` | `/api/bridges/{bridgeid}/networks/{role}` | Remove the `secondary` or `backup` (and its change, if any) from every switch. `409 primary_required`; `409 network_in_use` (with `switches`: macs on it now) |
| `PUT` | `/api/bridges/{bridgeid}/networks/access-points/{ap}` | `{ "name": "Living room" }`: names an access point (6 lowercase hex characters) for every switch of the home → `{ ap, name }`. Trimmed, at most 40 characters (`400 validation_error`); empty or `null` clears it. `404 not_found` for an access point that no switch of the account on that Bridge reported. Never sent to a switch; deleted with the Bridge, or once it is over 30 days old and no switch of the home has that access point in its history or as its current one |
| `GET` | `/api/bridges/{bridgeid}/networks/access-points` | 30 days of hourly history of every switch on the Bridge: its time and signal on each access point, and its transmit power (below). The Wi‑Fi networks page reads it once when it opens, and again at most every 10 minutes while it stays visible; its rows and **Access points over time** share that one answer |
| `GET` | `/api/switches/{mac}/reports?hours=24` | One switch's check-ins over the last `hours` (1 to 720), or up to `end` (ISO 8601) (below). `400 validation_error` for a range that is not one, or that is older than the 30 days kept |
| `PUT` | `/api/switches/{mac}/wifi-key` | `{ "wifi_pk": "<43 chars>", "link"?: true }`, from Setup after `HUEPUB`: pin the board's key → `{ status: "confirmed" }`. Works without a switch row. Ends a conflict; ends a Block only with `"link": true` (Setup's Link to console sends it). `400` for a malformed or low-order key. Recorded in the audit log in the same transaction |
| `POST` | `/api/switches/{mac}/wifi-key/dismiss` | Clear a firmware-version or missing-`net` conflict on a `confirmed` key. `409 not_dismissable` otherwise |
| `POST` | `/api/switches/{mac}/block` | Block the switch → `{ blocked: true, revoked_key_ids: […], switches: [{ mac, label }…] }`: the response names every switch on the revoked keys. `409 nothing_to_block` when no device key is recorded (no conflict and no pending key) |

`seals` maps each switch to its blob and the key it was sealed to:
`{ "<mac>": { "wifi_pk": "…", "sealed": "…" } }`. Each `sealed` must be 168
base64url characters whose first byte is `0x01` (`400 invalid_sealed`). A mac
that is not a switch of the account on that Bridge is `404 not_found` (with
`switches`). A mac whose key is no longer usable, or no longer that `wifi_pk`,
is refused with `409 key_changed`, with `switches` (the page reloads and seals
again). Switches on the Bridge
without a usable key get nothing and are listed in the result's `skipped`. The
SSID is 1–32 bytes of UTF-8 (`400 validation_error`).

`GET` (and `sync`) answer:

```json
{
  "bridgeid": "001788FFFE123456",
  "roles": {
    "primary": {
      "current": [{ "ssid": "Casa", "switches": 12, "delivered": 9 }],
      "next": { "id": "c4", "ssid": "Casa", "sealed_for": 12, "received": 9, "moved": 0, "can_cancel": true, "not_moved": ["aabbccddeeff"] }
    },
    "secondary": { "current": [], "next": null },
    "backup": { "current": [{ "ssid": "Tomas’s iPhone", "switches": 12, "delivered": 12 }], "next": null }
  },
  "switches": [
    {
      "mac": "aabbccddeeff",
      "label": "Kitchen",
      "product": "simple",
      "firmware": "0.9.0",
      "wifi_capable": true,
      "key": "confirmed",
      "wifi_pk": "…",
      "fingerprint": "3f9a 0c21 77be 5d04",
      "pending_fingerprint": null,
      "conflict": null,
      "blocked": false,
      "net_in_use": { "id": "u1", "role": "primary", "next": false, "ssid": "Casa" },
      "net_in_use_since": "2026-12-08T14:02:00Z",
      "wifi_signal": { "rssi": -76, "drops": 2, "reason": 200, "uptimeMin": 300, "txPower": null, "txLimit": null, "seenAt": "2026-12-23T08:30:00.000Z" },
      "reports_access_points": true,
      "access_point": { "ap": "a1b2c3", "name": "Living room", "signal": -76, "seen_at": "2026-12-23T08:30:00.000Z" },
      "networks": [{ "id": "u1", "role": "primary", "next": false, "ssid": "Casa", "delivered": true }],
      "reenter": []
    }
  ]
}
```

- `current` groups the switches' current credentials of a role by SSID (each
  switch may hold its own `u` id for the same SSID). Once the role has at
  least one console (`c`) item, only the newest console item is listed: older
  console items and board `u` items of that role count as neither received nor
  waiting. A role with no console item keeps the grouping by SSID. `switches`
  counts the switches that hold the item, except a blocked switch that never
  got it. `delivered` counts those whose row is delivered. The difference
  waits for the switch's next check-in.
- `received` counts switches that applied a `net` carrying the change; `moved`
  those that reported `wifi` on it; `not_moved` names the rest.
- `wifi_capable` is `false` for firmware below the feature version ("needs a
  newer firmware"). `key` is `none`, `pending`, `trusted` or `confirmed`.
  `wifi_pk` is present only when the key is `confirmed` or `trusted` and
  `conflict` is `null`, there is no pending key and the switch is not Blocked.
  `conflict` is `null`, `"key"` (a different `wifi_pk`) or `"firmware"`
  (firmware version, a register without `wifi_pk`, or a poll without `net`).
  `fingerprint` is the held key's fingerprint (§ "Switch Wi‑Fi key"), or
  `null`; `pending_fingerprint` the pending key's, or `null`. Show the
  unusual-key alert when `conflict` is not `null` or `key` is `pending`.
- `wifi_signal` is the switch's latest Wi‑Fi report (§ `GET /api/device/config`,
  "Wi‑Fi report"): `rssi`, `drops`, `reason`, `uptimeMin`, `txPower` and
  `txLimit` as it sent them (each may be `null`), and `seenAt`, when the
  console got it. It is `null` for a switch that never sent one. The Networks
  page shows it as the **Signal** and **Wi‑Fi drops** columns, with the
  transmit power and any battery limit under the signal.
- `reports_access_points` is `true` once the switch sent any of `ap`, `aps` or
  `no_wifi` (§ `GET /api/device/config`, "Access points").
- `access_point` is the access point of the switch's last such report: `ap`,
  its `name` (or `null`), and `seen_at`, when the console got it. `signal` is
  the `rssi` of that same poll, or `null` when it brought none: `wifi_signal`
  can be from another poll. `access_point` is `null` for a switch that never
  reported one, or whose last report had no `ap`.
- `reenter` lists items marked "re-enter the password" (`{ id, role, next, ssid }`):
  dropped after a `net_error`, or voided by a pin of a new key.
- A role's newest console item counts its "re-enter" rows too (a newer item
  every holder must re-enter still outranks an older one), except an item held
  only by Blocked switches that never received it.
- The UI reads each switch's key, conflict and capability per Bridge from this
  `GET`; `GET /api/switches` gains no field for them.
- No response carries `sealed`: only the poll to its own switch does.
- Every write in the table answers the same body as `GET` (after the change),
  plus `skipped` (macs that got no blob) for create, replace and `seals`,
  `in_use` for `seals`, and `promoted` / `not_moved` for finish. Naming an
  access point answers only its name.

`GET /api/bridges/{bridgeid}/networks/access-points` answers:

```json
{
  "bridgeid": "001788FFFE123456",
  "start": "2026-11-23T09:00:00.000Z",
  "hours": 720,
  "now": "2026-12-23T08:30:00.000Z",
  "names": { "a1b2c3": "Living room" },
  "switches": [
    {
      "mac": "aabbccddeeff",
      "ap_hours": [[718, "a1b2c3", 3600, 208800], [719, "a1b2c3", 1500, 87000], [719, "none", 300, 0]],
      "tx_hours": [[718, 14, null], [719, 14, 14]]
    }
  ]
}
```

- It covers `hours` hours from `start`. Hours are numbered from 0; the last
  one (719) is the hour of `now`, still running.
- `ap_hours` items are `[hour, ap, seconds, signal sum]`: `ap` is an access
  point id, `"other"` or `"none"` (no Wi‑Fi), and the average signal over any
  hours is -(sum of the signal sums) / (sum of the seconds), in dBm. Time is
  in the hour it was reported in, so an hour can hold more than 3600 seconds.
  An hour without a report has no item: that is not time without Wi‑Fi.
- `tx_hours` items are `[hour, highest tx_power, lowest tx_limit or null]`, in
  dBm.
- `switches` lists every switch of the account on the Bridge, with empty lists
  for one that reported nothing. `404 not_found` for a Bridge that is not the
  account's.

`GET /api/switches/{mac}/reports` answers:

```json
{
  "mac": "aabbccddeeff",
  "from": "2026-12-24T09:00:00.000Z",
  "to": "2026-12-24T12:00:00.000Z",
  "now": "2026-12-24T12:00:00.000Z",
  "since": "2026-12-24T09:30:00.000Z",
  "points": [[1800, 3600, -49, "a1b2c3", 8.5, 14, 88], [3600, 3630, -50, "a1b2c3", 8.5, 14, 87]],
  "drops": [[3600, 2, 200]],
  "restarts": [],
  "has_battery": true,
  "battery_full_at": null
}
```

- Times inside the lists are seconds from `from`. `since` is the oldest
  check-in kept, of any time; `null` when there is none.
- `points` items are `[start, end, rssi, ap, tx_power, tx_limit, battery]`,
  `null` for a value that was not sent. A check-in holds until the next one.
  When the next is more than two check-ins late, it holds for one, and the time
  after it is in no point. At most about 720 points: in a long range, check-ins
  closer together than a point is long are one, with their average signal, most
  common access point, highest power, lowest limit and last battery level.
- `drops` items are `[check-in, how many, last reason]` and `restarts` items
  `[check-in, how many, new firmware version or null]`, at the check-in that
  first reported them. A restart is another `boot`, or for a switch that sends
  none, an `uptime` lower than the one before.
- `battery_full_at` is the last check-in at 100% in the 30 days.
- `404 not_found` for a switch that is not the account's.

---

## Human APIs (session cookie, not the device token)

Used by the console UI. Firmware does not call these.

**Origin check (CSRF).** A request with the session cookie whose method is not
`GET`, `HEAD` or `OPTIONS`, to any path under `/api/` except Better Auth's own
`/api/auth/*`, must show it comes from the console's own pages: a
`Sec-Fetch-Site: same-origin` header, or, when the browser sends no
`Sec-Fetch-Site`, an `Origin` header naming the host the request was sent to
(the first value of `x-forwarded-host`, else `host`) or the console's public URL
(`BETTER_AUTH_URL`). Anything else, a missing or `null` `Origin` included,
answers `403 invalid_origin` and does nothing. A cookie caller from a script
must send `Origin` or `Sec-Fetch-Site` itself. The session cookie is
`SameSite=Lax`, which a sibling subdomain (same site) still receives. Device,
CI and webhook callers send no session cookie and are not checked.

| Method | Path | Body / result |
| --- | --- | --- |
| `GET` | `/api/keys` | `{ keys: [{ id, name, prefix, created_at, last_used_at }] }` |
| `POST` | `/api/keys` | `{ "name": "Kitchen XIAO" }` → includes `token` **once** |
| `DELETE` | `/api/keys/{id}` | revoke |
| `GET` | `/api/bridges` | snapshots |
| `GET` | `/api/bridges/{bridgeid}` | one snapshot |
| `DELETE` | `/api/bridges/{bridgeid}` | remove a Bridge no switch of the account is on → `{ removed: true }`; `409 bridge_has_switches`, `404 not_found` |
| `GET` | `/api/switches` | registered boards; each has `applied_rev` (or `null`), `config_status` (`current` \| `pending` \| `not_applied` \| `ahead` \| `unknown`), `rev_changed_at`, `next_poll_at`, and for OTA `firmware_seen_at`, `latest_firmware`, `ota_capable`, `ota_status` (`current` \| `behind` \| `offered` \| `failed` \| `ahead` \| `unknown`), `ota_offered_at`, `ota_error`, `ota_error_at`, `ota_error_version` (the release that failed, or `null` when not known; a failure of another release than `latest_firmware` does not make `ota_status` `failed`) |
| `GET` | `/api/switches/{mac}` | `{ found: false }` or `{ found: true, last_seen_at, firmware, label, key_revoked, applied_rev, config_status, next_poll_at, firmware_seen_at, latest_firmware, ota_capable, ota_status, ota_offered_at, ota_error }` (Setup reads it after Detect) |
| `POST` | `/api/switches/sync` | the Switches page calls it every 30 s while visible: every switch polls fast for 15 min; returns `{ switches: [{ mac, rev, applied_rev, config_status, rev_changed_at, next_poll_at, last_seen_at }] }` |
| `POST` | `/api/switches/{mac}/ota` | offer the product's current release to this switch (a downgrade when the switch is ahead). `409 not_ota_capable` (not Simple ≥ 0.6.0 or Round ≥ 0.6.0), `409 no_release`, `409 already_current`, `409 wifi_downgrade_blocked` (the release is below the home Wi-Fi feature version, Simple 0.9.0 / Round 0.11.0, and the switch runs that version or later or holds a Wi-Fi key; `details` says why; nothing is offered, for a downgrade and for an update alike). The last failure (`ota_error`, `ota_error_at`) is kept when the release offered is the one that failed, since the switch still waits out its hour or a restart; an offer of another release clears it |
| `DELETE` | `/api/switches/{mac}/ota` | cancel the offer; the last failure is kept |
| `POST` | `/api/switches/{mac}/restart` | ask the switch to restart at its next poll (§ `restart`); returns the switch, with `restart_capable`, `restart_requested_at` and `restarted_at`. Asking again while one waits changes nothing. `409 not_restart_capable` when its firmware does not take `restart` (Simple < 0.12.0, Round < 0.20.0) or it has not reported a `boot` yet |
| `DELETE` | `/api/switches/{mac}/restart` | cancel it, if the switch has not picked it up yet |
| `POST` | `/api/bridges/{bridgeid}/ota` | offer the current release to every switch on that Bridge that can update over Wi-Fi and is behind (never a downgrade); returns `{ offered: [mac…] }`; a switch's last failure is kept as in `POST /api/switches/{mac}/ota` |
| `POST` | `/api/switches/{mac}/replace-config` | switch `ahead`: moves `rev` past the switch's so its next poll takes the console's config. `409 not_ahead` otherwise |
| `PATCH` | `/api/switches/{mac}` | `{ "label": "Kitchen" }` or `{ "label": null }` — console display name |
| `DELETE` | `/api/switches/{mac}` | remove the switch (its recipes, pages and Simple channels go with it) and revoke its key unless another switch of the account uses it → `{ removed: true, key_revoked }`; `404 not_found` only when there was no such switch when the request started; `409 switch_blocked` while the switch is Blocked (§ Home Wi‑Fi networks), read in the same statement as the delete; `503 busy` when the row changed under the delete and is neither gone nor Blocked (retry). A second request for a switch another request just removed answers `{ removed: true, key_revoked: false }`. The board then gets `401` (§ Auth) and keeps its NVS recipes; Setup's Link to console adds it back |
| `GET` | `/api/switches/{mac}/channels` | Simple channel settings (`channelSettings[]`). Round Display: `400 round_switch_uses_pages` |
| `PUT` | `/api/switches/{mac}/channels` | replace Simple channel settings; increments `rev`. Round: `400 round_switch_uses_pages` |
| `GET` | `/api/switches/{mac}/pages` | round pages + recipes. A page with two lights always comes as `left` and `right`, also when it is stored as the older `short` + `double_click` pair |
| `PUT` | `/api/switches/{mac}/pages` | replace pages, swipe axis, timeout, and page recipes; increments `rev`. Every page must have a group. A page with two lights takes `left` and `right` (`docs/round-pages.md` §8.3 and §12); the older `short` + `double_click` pair on two lights is accepted and stored as sides, both `toggle`. A refused save is `400 validation_error` and stores nothing |
| | `/api/bridges/{bridgeid}/networks…`, `/api/switches/{mac}/wifi-key…`, `/api/switches/{mac}/block` | home Wi‑Fi networks, the switch's Wi‑Fi key, Block: § Home Wi‑Fi networks, "Human API for a Bridge's networks" |

### `PUT /api/switches/{mac}/channels`

```
PUT /api/switches/aabbccddeeff/channels HTTP/1.1
Cookie: __Secure-hsw.session_token=…
Content-Type: application/json
```

```json
{
  "channels": [
    {
      "id": "d0",
      "kind": "maintained",
      "flip": "toggle",
      "group": { "rtype": "room", "rid": "11111111-2222-3333-4444-555555555555" },
      "target": { "rtype": "grouped_light", "rid": "66666666-7777-8888-9999-000000000000" },
      "scenes": ["99999999-aaaa-bbbb-cccc-dddddddddddd"],
      "double": null,
      "hold": null
    },
    {
      "id": "boot",
      "kind": "momentary",
      "group": { "rtype": "room", "rid": "11111111-2222-3333-4444-555555555555" },
      "target": { "rtype": "light", "rid": "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" },
      "scenes": [],
      "double": null,
      "hold": null
    }
  ]
}
```

A channel left out is not used. `scenes` is the wall-switch double-click
list. For a push button, `double` is `null` or
`{ "action": "recall_scene", "targets": ["<scene rid>", …] }`, and `hold` is
`null`, `{ "action": "dim", "target": … }`, or
`{ "action": "off", "target": { "rtype": "grouped_light", "rid": "<the group's>" } }`.
On BOOT, `hold: null` means the 3 s press re-pairs with the Bridge.

A `dim` hold dims what Click controls: the console stores its `target` as the
channel's `target`. A body with a different `dim` target is not refused; the
console replaces it with the channel's `target` and returns the result.

`label` is optional: the name the user gives the switch, shown only in the
console and never sent to the board (`GET /api/device/config` leaves it out).
A string is trimmed, and an empty string or `null` clears it. A channel sent
without `label` keeps the name already stored, so a page opened before names
existed cannot erase them. The response's `channels` carry `label`.

`flip` is optional and only for a `maintained` channel: `"toggle"` (each flip
of the lever toggles the target) or `"set"` (closed = on, open = off). A
channel stored before the field existed is `"set"`. A `maintained` channel
sent without `flip` keeps the stored value (`"set"` for a new channel, or one
that was a push button), the same rule as `label`. A `momentary` channel with
`flip` is refused. `GET` and the response's `channels` carry `flip` on every
`maintained` channel and leave it out on `momentary` ones.

Validation, with the `error` code:

| Rule | `error` |
| --- | --- |
| `id` is a channel the switch registered, listed once | `invalid_channel` |
| `boot` is `momentary`; only `maintained` has `scenes` and `flip`; only `momentary` has `double` / `hold`; `double` is a scene list; `hold` is `dim` or `off` | `channel_kind_not_allowed` |
| `target` is the group's `grouped_light` or one of its lights (a `dim` hold takes the same target); an `off` hold targets the group's `grouped_light` | `target_outside_group` |
| An `off` hold while the click target is already the whole group | `validation_error` |
| `label` is a string or `null`, at most 40 characters after trimming | `validation_error` (a non-string is a 400 on the body) |
| `flip` is `"set"` or `"toggle"` | a 400 on the body |
| Every scene belongs to the group | `scene_outside_group` |
| `group` is a room or zone in the snapshot; `scenes` holds 0–8, a `double` / `hold` list 1–8, no duplicates | `validation_error` |
| Switch firmware is older than 0.3.0 | `409 firmware_update_required` |

Response:

```json
{ "ok": true, "mac": "aabbccddeeff", "rev": 13, "channels": [ ] }
```

---

## Removed

`POST /api/ingest` and `GET /api/ingest` return `410 gone`. Use
`POST /api/device/register`.

`GET` and `PUT /api/switches/{mac}/recipes` return `410 gone`. Simple
switches use `/api/switches/{mac}/channels`; Round uses `/pages`.
