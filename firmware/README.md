# ESPHome Kiln API

ESP based controller to control a Kiln and program firing schedules.
The UI lives in this monorepo at [`apps/web`](../apps/web).

## Quickstart

> [!WARNING]
> This controls mains-powered heating equipment, and a fault can cause fire,
> serious injury or death. Read [Safety](../README.md#safety) before you
> connect a heater.

From the `firmware/` directory, make a private copy of the [example](devices/example_kiln_api.yml).

```sh
mkdir -p devices/local
cp -n devices/example_kiln_api.yml devices/local/kiln.yaml
```

Git ignores `devices/local/`. Orca copies it from the primary checkout when creating
a workspace. Keep the latest configs there so new workspaces get your changes.

The example targets an M5Stack AtomS3 (ESP32-S3) with a
KMeter-ISO thermocouple amplifier on I2C and an SSR on G38: change the pins and
sensor to match how you connected yours, and autotune the PID gains. The
component needs ESP-IDF (`esp32: framework: type: esp-idf`) and ESPHome ≥ 2026.12.

The most important piece is the climate component with the `kiln` id, that is where
this module interacts with. How you then implement the `sensor` and `heat_output`
doesn't really matter.

Upload this using [esphome cli](https://esphome.io/guides/getting_started_command_line/):
```
esphome run devices/local/kiln.yaml
```

When this upload completes you will find a new Wifi access point, connect to this
and follow the steps on how to connect it to your local Wifi.

Then open [http://kiln.local](http://kiln.local), or see
[Reaching the kiln](#reaching-the-kiln) if it doesn't load.

You can also set the WiFi network in the config instead of through the access
point ([docs](https://esphome.io/components/wifi/)).

## Reaching the kiln

The device announces `<name>.local` over mDNS, where `<name>` is
`esphome: name:` in your config (not `friendly_name`). If `http://kiln.local`
doesn't open:

- Check the name. `name_add_mac_suffix: true` adds the MAC address, and
  `mdns: disabled: true` turns the `.local` name off.
- Type `http://` in full. The device doesn't serve HTTPS.
- Older Android, some Windows setups, guest WiFi, VLANs and some mesh routers
  don't pass mDNS.

Otherwise, reserve the kiln's IP address in your router and use that, or give it
a local DNS name such as `kiln.home.arpa`.

## Updating firmware

The React UI has no firmware upload form. Update over the network with either:

- The ESPHome CLI. `esphome run devices/local/kiln.yaml` compiles, uploads and
  shows the logs. `esphome upload devices/local/kiln.yaml --device kiln.local`
  uploads an existing build.
- The Home Assistant ESPHome dashboard: **Install** → **Wirelessly**.

The example uses `ref: main` with `refresh: 0s`, so each build fetches the
latest component. Set `ref:` to a commit or tag to pin a version.

Update only while the kiln is idle. Flashing reboots the device, which stops a
firing. After the reboot the firing waits for review with the heater off, as
after a power cut (see [Firing recovery](#firing-recovery)). The device
doesn't check this for you.
`captive_portal` also enables web OTA at `/update`, without authentication.
The device accepts an upload there even mid-firing.

## Schedule library

The library lives on the controller. Saving, renaming and deleting schedules
never start a firing. The web UI (`apps/web`) manages the library.
Use the plural `/kiln/schedules` endpoints for the library. The singular
`POST /kiln/schedule` starts a firing.

| Request | Body | Successful response |
| --- | --- | --- |
| GET `/kiln/schedules` | | `{schedules: [{id, revision, name, step_count}]}` |
| GET `/kiln/schedules/{id}` | | `{id, revision, name, schedule}` |
| POST `/kiln/schedules` | `{name, schedule}` | Saved schedule including ID and revision |
| POST `/kiln/schedules/{id}` | `{revision, name, schedule}` | Updated schedule including ID and revision |
| POST `/kiln/schedules/{id}/delete` | `{revision}` | `{"status":"ok"}` |

Send JSON bodies under 4096 bytes. A library holds 20 schedules with 1–40
steps each. Steps use the firing API's `[ramp °C/h, target °C, hold minutes]`
format and ranges. Names must be unique after trimming, case-sensitive,
and 1–64 UTF-8 bytes without embedded NULs. To duplicate, create a copy
under a new name.

Treat IDs as opaque. Use the revision returned by the most recent read or
save. A stale revision returns 409. Reload before reconciling edits, including
after a lost response or uncertain commit. Deleted IDs return 404. Invalid
bodies return 400 and validation errors return 422. A full library, storage
failure or attempted change during a firing returns 409. That includes any
time the climate mode isn't OFF, such as HEAT set from Home Assistant with no
schedule running. Read the JSON `reason` for details. Reads remain available
during firing.

### Storage and recovery

The example's ESP-IDF partition table allocates 448 KiB to shared NVS.
Each slot in the `kiln_library` namespace alternates between two versioned,
CRC-checked records. At most 40 × 319 bytes (12,760 bytes) of payload are
stored, plus NVS overhead. Each change writes one record, commits it and
checks the readback. Identical saves skip the write. A free-space check
budgets 16 KiB for other NVS users. It applies only when the library grows, so
edits that don't grow a record, and deletions, still work when the partition is
crowded. Actual space depends on device configuration and fragmentation.

Boot selects the latest valid copy per slot, including deletion markers.
A damaged copy is skipped and the next save of that slot overwrites it. Every
record format starts with its format byte and ends with a CRC-32 of the rest.
A slot with no valid copy, a read error, or a CRC-valid record in an unknown
format disables the library to avoid overwriting it. The component never erases the partition.
A factory reset, flash erase or ESPHome's own NVS recovery may erase schedules.
Firing progress and the [firing trace](#firing-trace) have their own namespaces.

The simulator saves `schedules.db.json` in its working directory via a temporary
file and rename. Run a single simulator per working directory. Browser tests
pass `--memory` for an isolated library.

An acknowledged save is durable, and the format is designed so that an
interrupted one leaves the previous revision. Host tests cover a write cut
off partway. On the device, three power cuts during rapid saves each left the
library at the last acknowledged revision or the save in flight, intact
([log](../docs/device-tests/2026-12-20-library-power-cuts.md)). A save can
commit even though its reply is lost, so a client that gets no answer must
reload before retrying.

On the example AtomS3 with the default partition table, a full library needs
about 3.4% of NVS, and a write and commit takes about 5 ms against 60–110 ms
for a save over WiFi. Space and flash wear don't limit the library, so
raising its limits is a contract and request-size question
([log](../docs/device-tests/2026-12-20-nvs-storage.md), which also explains
how to measure again).

Results from the real kiln, and the test firings still owed before a release,
are in [`docs/device-tests`](../docs/device-tests/README.md).

## Schedules in state responses

`GET /kiln/state` returns `{name, steps_hash}` for the running `schedule`.
Fetch `GET /kiln/firing` for the full steps.
`recovery.schedule` still includes the full steps for review.
Replacing `steps` with `steps_hash` is a breaking change. Update the UI and
firmware together.

An empty schedule has hash 0. Otherwise start at 2166136261 and, for each
ramp, target and hold in order, XOR the hash with the whole integer and
multiply by 16777619, keeping the low 32 bits. The result is unsigned.
Different schedules can share a hash, so use the firing metadata too when
matching a running firing's trace to a state response. An ended firing is
matched on its `last_firing` fields instead (below).

## Last firing and opening status

For 24 hours after completion, cancellation or a fault shutdown,
`GET /kiln/state` includes `last_firing`: the firing's `id`, `ended_at` and
`outcome` (`completed`, `cancelled` or `fault`). Its schedule, start details and
peak are in [`GET /kiln/firing`](#firing-trace), along with those three.
Starting another firing clears the summary. A firing under review takes
precedence, and gets no summary of its own if it's discarded.

The two replies describe the same firing when all three fields match. If
`ended_at` is 0, a client must also drop old copies: see decision 2 in
[`packages/contract/AGENTS.md`](../packages/contract/AGENTS.md).

**Peak temperature** (`peak_temperature` in `/kiln/firing`) is the highest
measured temperature the controller samples at the start, during its one-second
control loop or when the firing ends. It can differ from the schedule's highest target and
can miss brief peaks between samples. The measured temperature through the
firing and its cooling is in the [firing trace](#firing-trace).

The controller measures those 24 hours using uptime. A timestamp of 0
means NTP was unavailable at that point and the UI shows “Unknown”.
On reboot, the controller reuses the [snapshot and end record](#storage-and-checkpoints)
when their ids match the newest firing. This adds **no flash writes**.
Restoring a summary requires a recorded end time and a synced clock.
If a firing couldn't be recorded, its summary is available in RAM only.

When there is no running or interrupted firing, `opening` reports
`ready_temperature` and a `phase`. During a firing or review, `opening` is null.

| Phase | Meaning |
| --- | --- |
| `unknown` | No fresh, valid temperature or the climate mode is not OFF |
| `cooling` | Heater off and above the threshold, even after 24 hours |
| `ready` | Heater off, at or below the threshold and a recent firing |
| `idle` | Heater off, at or below the threshold and no recent firing |

The PID's temperature sensor must publish at least once every 30 seconds
(the example publishes every second). When idle, the API reports a null
temperature and `unknown` until the first reading and after 30 seconds
without a new reading. The window spans several 5 s UI polls, so a working
sensor never lets the advisory lapse between polls. A new publication counts
even if the value is unchanged. Polling the API does not refresh the reading.

`opening.valid_for_ms` gives the whole milliseconds left on that 30-second
timer, or 0 when the phase is `unknown`. Status counts from the start of
the request to allow for network delays. When the timer expires, it shows
“Opening status unavailable” in place of Cooling or Ready to open until
a fresh reading arrives. The last firing summary stays visible.

Set `ready_temperature` under `kiln_api` in the device YAML. The default
is **50 °C**. This advisory uses the thermocouple reading and climate mode.
It cannot verify that the ware has cooled throughout or that power is
isolated. Follow the kiln manufacturer's instructions. The advisory
never changes heater control.

## Home Assistant events

An optional [event entity](https://www.home-assistant.io/integrations/event/)
reports what a firing is doing, for automations:

```yaml
event:
  - platform: kiln_api
    name: "Firing"
```

| Event type | Sent when |
| --- | --- |
| `started` | A schedule starts |
| `resumed` | An interrupted firing is resumed |
| `hold_started` | A step reaches its target and its hold begins, or begins again after a resume |
| `completed` | The last step is done and the heater is off |
| `cancelled` | A running firing is stopped by hand |
| `fault` | `fault_shutdown()` ended a firing, or switched off HEAT set without one |
| `ready_to_open` | The kiln has cooled to `ready_temperature` after a firing |

- An event carries only its type. Read the temperature from the kiln's own
  sensor.
- `ready_to_open` is sent as the kiln cools past the threshold, within 24 hours
  of the firing ending, like the UI's
  [opening status](#last-firing-and-opening-status). Starting or resuming a firing
  cancels it. It's sent once, but can repeat if the controller restarts within
  those 24 hours and the kiln then goes above the threshold and cools again. It's
  an advisory with the same limits.
- A reset or power cut during a firing sends nothing, and neither does
  discarding that firing. It [awaits review](#firing-recovery) with the heater
  off, so check the kiln's page if a firing goes quiet.

Don't rely on events for safety:

- Nothing is stored for later. An event sent while Home Assistant is
  disconnected is lost, a `fault` included, and isn't sent on reconnect.
- This is for ESPHome's native API (`api:`). Events over MQTT are untested, and
  ESPHome's MQTT may keep the last one on the broker.
  By default it also waits on the network, which can hold up the firing's
  control loop: set `idf_send_async: true` under `mqtt:`.
- Don't block in an `on_event:` automation, such as with `delay()` in a lambda.
  It runs on the main loop, which also controls the firing.
- `fault` doesn't cover a wrong reading or an SSR that has failed closed. A
  controller that has lost power can't send anything.

### Example automations

Change the entity id and the notify action to yours. Use the
[`event.received`](https://www.home-assistant.io/triggers/event.received/)
trigger: a plain `state` trigger can also run when the entity only comes back
from `unavailable`.

```yaml
- alias: "Kiln: fault"
  triggers:
    - trigger: event.received
      target:
        entity_id: event.kiln_firing
      options:
        event_type: fault
  actions:
    - action: notify.notify
      data:
        title: "Kiln fault"
        message: "The controller switched the heater off. Check the kiln."

- alias: "Kiln: finished or ready to open"
  mode: queued  # two events can arrive together
  triggers:
    - trigger: event.received
      target:
        entity_id: event.kiln_firing
      options:
        event_type: [completed, ready_to_open]
  actions:
    - action: notify.notify
      data:
        title: "Kiln"
        message: >-
          {{ 'The firing completed. Wait for it to cool.'
             if trigger.to_state.attributes.event_type == 'completed'
             else 'The kiln has cooled to its opening temperature.' }}
```

## Losing the thermocouple reading

A sensor that stops responding may publish nothing at all. The KMeter-ISO driver
only logs a warning. The PID then keeps its last reading and its last output, so
the heater would stay on however hot the kiln got. A YAML failsafe that checks
for NaN never sees it.

So `kiln_api` ends the firing as a fault and switches the climate OFF once 30
seconds pass without a usable reading. It does the same when Home Assistant has
set HEAT with no firing. The firing can't be resumed, even once the reading is
back. Starting or resuming is refused without a reading from the last 30
seconds.

- The sensor must read and publish at least every 30 seconds, even if the value
  hasn't changed. A `delta` filter alone can end a healthy firing.
- Both the sensor's raw reading and its filtered value must be recent. A
  `heartbeat` filter repeats the last value after the sensor stops, but that
  doesn't count as a raw reading. A `copy` or `template` sensor that repeats old
  values does, so give the climate the thermocouple's own sensor.
- `kiln_api` doesn't end a firing over one NaN. The example's YAML failsafe does if
  it sees one at its 5 s check. Keep it: it acts sooner.
- This doesn't detect a wrong reading, such as from a broken thermocouple on an
  amplifier that still answers.
- It can't switch off an SSR that has failed closed. Use an independent
  over-temperature cut-off.

## Firing trace

The controller records the measured temperature of a firing and of the cooling
after it. It keeps one firing: the next start clears it. The recorder only
watches. It runs after the control work, and no failure of it can change,
delay or end a firing.

### API

`GET /kiln/firing?since=<n>` returns the running firing, else the interrupted
one, else `last_firing` for the 24 hours `/kiln/state` reports it:

| Field | |
| --- | --- |
| `id` | The firing's id |
| `schedule` | Full `{name, steps}` as started |
| `started_at`, `start_temperature` | When the firing started, 0 if the clock wasn't synced, and the reading then in whole °C |
| `outcome`, `ended_at`, `peak_temperature` | How and when the firing ended, and its peak in °C to 0.1. All `null` while it runs or awaits review. `ended_at` is 0 if the clock wasn't synced. |
| `interval_s` | Seconds between `samples`: 60, doubled each time the trace fills |
| `samples` | °C to 0.1, up to 1,800. `samples[i]` was taken `i × interval_s` after the start. `null` means no fresh reading, or the power was off. |
| `cooling` | `null` until the firing ends, then `{started_after_s, interval_s, samples}`: seconds from start to end, 120, and up to 720 samples |
| `more` | Whether samples remain after this page |

Every page has all of these. An ended firing whose trace is lost still has its
schedule, start and end details. Its samples are then missing or `null`, and
`cooling` can be `null` too, so use `outcome` to tell whether a firing ended.

`since` leaves out that many samples, counted through `samples` and then
`cooling.samples`, so a client can fetch only what's new. A reply is one page of
at most 480 samples, counted across both. While `more` is `true`, ask again with
`since` plus the number of samples received. Use that number, not 480, as a page
can be shorter. If `interval_s` differs from the client's copy or the previous
page's, the trace was thinned: start again from 0. Responses are sent with
`Cache-Control: no-store`.

| Status | When |
| --- | --- |
| 404 `no firing recorded` | There is no firing to serve |
| 422 `since must be a whole number` | `since` isn't plain decimal digits |
| 500, plain text | Not enough free heap for the body, or a schedule too long to leave room for 60 samples (below). The firing is unaffected. |

**Why pages.** The HTTP server runs every request on one task. A reply bigger
than the socket's 5,760-byte send buffer holds that task while a client has
stalled, and a stop sent from any client waits behind it. So a page's body is
kept to 5,504 bytes (`FIRING_BODY_BUDGET`), leaving 256 for the headers, which
take 151. Any library schedule fits with 480 samples. A longer schedule posted
straight to `/kiln/schedule` gets fewer samples a page.

A page with `more` true has at least 60 samples, so a whole record takes at most
42 pages. If a schedule leaves no room for 60, every request returns HTTP
500. That takes a request near its 4 KB limit whose text grows when written
back, such as steps sent as `1e3` or a name
of control characters. Only interrupted firings under review include full
steps in `/kiln/state`.

Without a matching cached record, the UI keeps live readings and Stop
available during a firing. It shows “Schedule steps unavailable.” When
connected, it offers “Retry loading steps”. The chart and step list stay
hidden until the schedule loads.

After a firing, Status takes the outcome, end time and opening advice from
`/kiln/state`, so a 500 doesn't affect them. Details it has already loaded stay.
Without any, it shows “Firing details unavailable.” in place of the name, start,
peak and steps. When connected, it offers “Retry loading details”.

The body is one allocation, refused if it would leave under 32 KB of heap free.

### Sampling

- **Firing:** every 60 s from the start. After 30 hours the 1,800 samples are
  full, so every second one is dropped and the interval doubles.
- **Cooling:** every 120 s from the end, however the firing ended. It stops
  after the first sample at or below `ready_temperature`, after 24 hours, or at
  a new start.

A reading over 30 seconds old is recorded as `null`, although the PID may still
hold it.

### Storage

Samples are held in about 5 KB of fixed RAM and written in chunks to the
`kiln_trace` NVS namespace: 15 firing samples (15 minutes at first) or 6
cooling samples (12 minutes) at a time. The cooling's first sample is written
alone, straight after the end, as its chunk may be the only one that holds when
the firing ended. Each chunk is one record, at most 55 bytes, framed like the
library's, and is never rewritten. There are 240 slots for the firing, about 5
days, and 121 for the cooling, which is all 24 hours. Past that, the rest is
kept in RAM only.

A chunk holds its firing's id and the CRC of the firing's snapshot record. The
id alone isn't enough: if a firing's records are lost, the next one can be given
its id. The trace in RAM is matched the same way before it's served, resumed or
discarded. If the controller holds another firing's trace, the firing asked for
reads as empty, and one that's resumed records from there on. Two firings with
the same id, schedule and start temperature, both started without a synced
clock, still can't be told apart.

All flash work happens after the control work in the 1 s loop, at most one
write or one erase per loop. Writes aren't read back. A new start doesn't erase
the old trace at once: its chunks are ignored and erased one per second.
Like the library, the trace never takes the last 16 KiB of NVS, so it can't
crowd out the firing records.

A stop request can wait for the operation in progress, as both hold the control
mutex. Moving the flash work outside it wouldn't turn the heater off sooner:
`update()` does that, on the same task that does the write.

A full trace holds 361 chunks of about four NVS entries, or 10% of the
example's partition. A 24 h firing and 24 h of cooling write about 217 chunks,
against at least 1,440 checkpoints: about a seventh as many writes.

After a reboot the trace is rebuilt from flash. Up to 14 firing samples and 5
cooling samples that weren't written yet are lost. A resumed firing carries on
where the clock says it is, with `null` for the time the power was off. Cooling
carries on once the clock syncs, if the firing's end was timed.

If a firing's end couldn't be saved, it can be resumed and end again, with
chunks from the first end still in flash. So each chunk holds how many times the
firing had been resumed, and the firing's checkpoints say what that count was
when it really ended. After a reboot:

- Firing samples are kept whichever run took them.
- The time of the end, and any cooling, is only believed from a chunk with the
  final count.
- If no such chunk was written, or the count can't be read, the end is taken
  from the clock: the saved end less the start, but never before the last sample
  kept. That can be wrong if the clock was changed during the firing.
- If the start or the end wasn't timed either, there is no cooling. This needs a
  cut in the second or two after the end, or failed writes.

If the count can't be read, the cooling written before the reboot is lost, and
what follows is kept in RAM only. The count can't repeat within a firing: a
resume saves the new one in both checkpoints before any heat, and `max_resumes`
stops it at 255 or below.

| Failure | Effect |
| --- | --- |
| A chunk can't be written, or is damaged | Its samples read as `null` after a reboot. It isn't retried. Failed writes and erases are logged at most once a minute, with a count of those left out. |
| The firing's snapshot couldn't be saved | Its trace is kept in RAM only, since a later firing may reuse its id |
| A slot can't be read at boot, or is from newer firmware | Traces are kept in RAM until the next boot, and nothing in the namespace is changed |

## Firing recovery

A reset or power cut stops a firing. The controller keeps a checkpoint of the
running firing in flash, so after the reboot the operator can resume it or
discard it. It never resumes on its own.

### Boot

ESPHome's PID climate restores the mode and setpoint it saved before the
reset. With nothing saved, it picks HEAT. Either could heat with no schedule to
advance or stop it. `kiln_api` sets up straight after the climate, before WiFi
holds up the rest of setup, and switches it OFF with a setpoint of 0. While an
interrupted firing awaits review, the control loop keeps the climate OFF
(within a second) even if Home Assistant asks for HEAT.

### API

`GET /kiln/state` has an `id` field: the running firing's id, or 0 when idle.
Every firing gets one, even if it couldn't be saved for recovery, and a resumed
firing keeps the id it had under review. Ids are unique only among those newly
allocated within a boot, and across boots only while the firing records work.
With the records disabled (see below), they start from 1 again on each boot,
and a failed cancel can then find an older firing with the same id. Stopping a
firing never needs its id: `POST /kiln/schedule/cancel` takes no body.

It also has a `recovery` field. It is `null`, or, while no schedule runs, the
interrupted firing:

| Field | |
| --- | --- |
| `id` | The firing's id. Send it back to resume. |
| `schedule`, `started_at`, `start_temperature` | As they were when the firing started. Editing or deleting the library entry doesn't change them. |
| `checkpoint` | `{step, phase, hold_remaining, target_temperature, temperature, saved_at}` from the last checkpoint, or `null` if none survived. `phase` is `hold` once the step's hold had begun. |
| `offline_seconds` | Seconds since the checkpoint, or `null` without a synced clock |
| `reset_reason` | `power_on`, `brownout`, `panic`, `watchdog`, `software`, `external` or `unknown` |
| `eligible`, `reasons` | Whether resuming is allowed now, and every reason it isn't |

| Request | Body | Response |
| --- | --- | --- |
| POST `/kiln/recovery/resume` | `{id}` | `{"status":"ok"}`, or 409: `no interrupted firing`, `interrupted firing has changed`, `recovery not available` |
| POST `/kiln/schedule/cancel` | | Also discards the interrupted firing |

`POST /kiln/schedule` answers 409 `interrupted firing awaiting review` until
the firing is resumed or discarded.

### When resuming is refused

The reasons are checked on every state read and again on resume. Limits are
optional keys under `kiln_api:` in the device YAML:

```yaml
kiln_api:
  recovery:
    max_outage: 60min          # time since the last checkpoint
    max_temperature_drop: 150  # °C below the checkpoint's reading
    max_temperature_rise: 25   # °C above it: the heater was off, so a stuck SSR?
    max_resumes: 1             # per firing, so a reset loop can't keep restarting it
```

| Reason | When |
| --- | --- |
| `checkpoint_damaged` | No checkpoint of the firing survived intact |
| `sensor_not_ready` | No thermocouple reading in the last 30 seconds |
| `time_unavailable` | The clock isn't synced yet, or wasn't when the checkpoint was saved. Without a time the outage can't be measured. |
| `outage_too_long` | Offline longer than `max_outage` |
| `temperature_dropped` | Cooled more than `max_temperature_drop` |
| `temperature_rose` | Warmed more than `max_temperature_rise` |
| `repeated_resets` | Already resumed `max_resumes` times |

A panic or watchdog reset may be resumed like a power cut: the review shows the
reason, and `max_resumes` stops a crash loop from restarting the firing twice.

### How a firing resumes

It carries on at the checkpoint's step, with the setpoint starting from the
current reading, as a new firing does:

- **Heating or cooling ramp:** ramps on at the step's rate from where the kiln
  is now. A cooling step the kiln has already cooled past ends at once.
- **Hold:** heats or cools from the current reading to the hold's target at
  the step's ramp rate, regardless of the original ramp direction, then holds for the time that was left at the checkpoint. Time offline never counts
  as time at temperature.

`id` and `started_at` keep their values, so the UI shows the firing behind its
plan by the time it was off.

ESPHome's PID keeps adding up its error while the climate is OFF, against a
setpoint of 0. The total falls to its lower limit (`min_integral`, −1 by default,
or full power) and would hold back the heat, for minutes if the kiln is only
just below its target. So `kiln_api` resets the PID's integral term as it switches
the climate to HEAT, for a new firing as well as a resumed one.

### Storage and checkpoints

The `kiln_firing` NVS namespace holds five records, each framed like the
library's, with a format byte and a CRC-32:

- **Snapshot** (keys 0 and 1, chosen by firing id): the schedule as started. It
  is written once, at the start. A firing's snapshot is kept after it ends,
  until the next firing but one.
- **Progress** (keys 2 and 3, alternating): step, phase, hold left, setpoint,
  reading, peak reading, time and resume count. It is 37 bytes.
- **End** (key 4): the id, outcome (completed, cancelled, fault or
  discarded), end time and peak reading of the last firing that stopped. With
  the snapshot this is enough for a last-firing summary
  ([#69](https://github.com/CallumHughes/esphome-kiln-controller/issues/69)).

Progress is saved at the start, when a hold starts, when a step ends, on
resume, and every 60 s while firing. At most a minute of hold is lost.
Interrupted ramps resume from the current reading anyway, so they lose
nothing.

Each save writes about three 32-byte NVS entries. A 24 h firing makes about
1,440 saves, or 4,300 entries. The example's 448 KiB partition holds about
14,000 entries, and NVS spreads the writes across it, so each flash sector is
erased about once every three such firings. At the ESP32 flash's rated 100,000
erase cycles, that allows hundreds of thousands of firings. A library save,
which is a larger write, measured about 5 ms. A checkpoint is smaller and runs
inside the 1 s control loop. Remeasure on hardware as the
[NVS log](../docs/device-tests/2026-12-20-nvs-storage.md) describes.

Storage failures affect recovery as follows:

- A firing is offered only if its snapshot and a checkpoint with the same id
  are intact and newer than the end record. A reset during any write leaves the
  other copy.
- If the snapshot can't be saved (storage full or failing), the firing runs
  without checkpoints and can't be recovered. It still has an id. Nothing of
  it is on flash, so stopping it writes no end record and can't fail, and a
  later boot may reuse its id.
- If a routine checkpoint fails, the next one tries again. Resume requires
  verified writes of both progress copies with the incremented count before
  enabling heat. This keeps the limit in force if either copy is damaged.
  A failed write leaves the heater off and the firing under review. A reboot
  after only one write succeeded may count that attempt as a resume.
- Cancel, completion, fault shutdown and discard stop heating and write the
  end record. If the write fails, the controller erases both progress copies
  and verifies their absence. A surviving snapshot without progress may
  appear as damaged after reboot but cannot resume.
- If neither operation can be verified, cancel and subsequent starts return
  HTTP 500 with `could not persist firing stop, retry cancel` for a stopped
  runner. A failed discard also returns 500 and keeps the firing under review.
  Retry cancel before resetting, as a surviving checkpoint may still resume.
- A read error or a record from newer firmware disables firing records
  until cancel can read and understand all records. Cancel retries the read
  and discards any interruption it finds. While the records remain unreadable,
  cancel still stops the runner but returns 500 and blocks new starts until
  a successful retry. Unknown formats are never overwritten.

### Automatic recovery: not enabled

Resuming a brief interruption without the operator, say a few seconds' power
dip, would save a load when nobody is watching. It stays off because:

- the heater would switch on unattended after a fault that may have caused the
  reset, such as a failing supply, a crash or a stuck SSR;
- a reset loop could reheat the kiln repeatedly (`max_resumes` limits this, but
  only per firing);
- Home Assistant or the UI may not even show the reset happened.

Enabling it would need: tighter limits (seconds offline, a few degrees of
change), only `power_on` and `brownout` resets, a notification the operator
can't miss, and a hardware test with the heater disconnected. Track it as its
own issue.

## Local test

curl -X POST http://kiln.local/kiln/schedule \
    -H "Content-Type: application/json" \
    -d '{"name":"test","schedule":[[999999,100,1],[10,15,0]]}'

curl -X POST http://kiln.local/number/template_temp/set?value=101

## Credits/Inspiration

* [esphome/esphome](https://www.esphome.io/)
* [jbruce12000/kiln-controller](https://github.com/jbruce12000/kiln-controller/tree/master/public)
* [libretiny-eu/esphome-kickstart](https://github.com/libretiny-eu/esphome-kickstart/tree/master/components/hub_api)
* [ssieb/custom_components](https://github.com/ssieb/custom_components/blob/master/components/web_handler/)
