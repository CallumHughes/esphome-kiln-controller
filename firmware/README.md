# ESPHome Kiln API

ESP based controller to control a Kiln and program firing schedules.
The UI lives in this monorepo at [`apps/react-web`](../apps/react-web). The
previous Svelte UI at [`apps/web`](../apps/web) is kept for rollback.

## Quickstart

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
component needs ESP-IDF (`esp32: framework: type: esp-idf`) and ESPHome ≥ 2026.7.

The most important piece is the climate component with the `kiln` id, that is where
this module interacts with. How you then implement the `sensor` and `heat_output`
doesn't really matter.

If there is some interest I might make some prefabbed PCB's, thumbs up this issue
if interested [#1](https://github.com/kiln-controller/esphome-kiln-api/issues/1)

Upload this using [esphome cli](https://esphome.io/guides/getting_started_command_line/):
```
esphome run devices/local/kiln.yaml
```

When this upload completes you will find a new Wifi access point, connect to this
and follow the steps on how to connect it to your local Wifi.

If that completes (and your router supports mDNS) you will be able to visit
[http://kiln.local](http://kiln.local)

If that doesn't work check the DHCP leases in your router or something like
[Angry IP scanner](https://angryip.org/download/) to find the device on your network.

Of course you could setup the network with Esphome as well [docs](https://esphome.io/components/wifi/)

## Updating firmware

The React UI has no firmware upload form. Update over the network with either:

- The ESPHome CLI. `esphome run devices/local/kiln.yaml` compiles, uploads and
  shows the logs. `esphome upload devices/local/kiln.yaml --device kiln.local`
  uploads an existing build.
- The Home Assistant ESPHome dashboard: **Install** → **Wirelessly**.

The example uses `ref: main` with `refresh: 0s`, so each build fetches the
latest component. Set `ref:` to a commit or tag to pin a version, or to roll
back.

Update only while the kiln is idle. Flashing reboots the device, which ends a
firing and loses its progress. The device doesn't check this for you.
`captive_portal` also enables web OTA at `/update`, without authentication.
That's what the Svelte UI's upload form posts to, and the device accepts an
upload there even mid-firing.

## Schedule library

The library lives on the controller. Saving, renaming and deleting schedules
never start a firing. The React UI (`apps/react-web`) manages the library;
the original Svelte editor still uses browser storage.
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
This storage does not preserve firing progress.

The simulator saves `schedules.db.json` in its working directory via a temporary
file and rename. Run a single simulator per working directory. Browser tests
pass `--memory` for an isolated library.

An acknowledged save is durable, and the format is designed so that an
interrupted one leaves the previous revision. Host tests cover a write cut
off partway. On the device, power was cut three times while a 40-step
schedule was being saved about 15 times a second
([#37](https://github.com/CallumHughes/esphome-kiln-controller/issues/37)).
Each time the library loaded after power-on, at either the last acknowledged
revision or the save in flight, with its steps intact. A save can commit
even though its reply is lost, so a client that gets no answer must reload
before retrying. None of these cuts landed inside the 4–5 ms flash write
itself. That case rests on the host tests and on NVS being designed to
survive power loss.

### Measured storage and save time

Measured on 2026-12-20 on the example AtomS3 (ESP32-S3, ESPHome 2026.12.1,
ESP-IDF 6.1.1, default partition table):

| What | Measured |
| --- | --- |
| NVS partition | `0x70000` (448 KiB) = 14,112 entries of 32 bytes |
| In use at boot | 234 entries (153 by the library, 2 schedules plus older copies and deletion markers), 13,752 available |
| One 8-step record | 74 bytes, 2 entries on first write, none extra when overwritten |
| Write and commit | 2.8–35 ms, median 4.7 ms over 680 writes of a 40-step record. About 1 in 100 takes around 30 ms, probably NVS page housekeeping |
| Save over WiFi | 60–110 ms end to end, against 43–55 ms for a read |

Use these when deciding whether to raise the limits:

- **Space.** A record holds at most 319 bytes (40 steps), about 12 entries
  including headers. Two copies for each of 20 schedules is 40 records, about
  480 entries or 3.4% of the partition. More than 13,000 entries stay free
  after the 512-entry (16 KiB) reserve, so space is not what limits the
  library. The record size grows with the step count, and the record count
  grows with the schedule count.
- **Flash wear.** NVS spreads writes across its pages, and each save writes a
  few hundred bytes at most, so a kiln's save rate won't wear the flash out.
- **Save time.** The flash write is a small part of a save. The HTTP round
  trip dominates.
- **Other limits.** Request bodies must stay under 4096 bytes. Each step is
  about 18 bytes of JSON, so a body holds roughly 200 steps. A record stores
  6 bytes per step. The whole library is also kept in RAM, about 6 KB when
  full, against about 250 KB of free heap at boot. Raising either limit needs
  changes to the contract (`packages/contract`), the firmware and the
  simulator together.

The figures came from temporary debug logging in `library_nvs.cpp`, added in
[#77](https://github.com/CallumHughes/esphome-kiln-controller/pull/77) and
since removed. To measure again, for example on another board or partition
table, restore those lines and read `esphome logs` while saving schedules. Two
warnings remain permanently: one when a save is refused for lack of NVS space,
with the entry counts, and one when a write fails.

Before release, run a supervised short test firing to check that reads work
and writes are refused throughout.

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