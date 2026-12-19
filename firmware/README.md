# ESPHome Kiln API

ESP based controller to control a Kiln and program firing schedules.
The UI lives in this monorepo at [`apps/web`](../apps/web).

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

A full library uses under 4% of the example's NVS entries, and flash wear is
not a practical limit. Saves take about 35 ms on an AtomS3 and survive a power
cut: an acknowledged save is durable, and an interrupted one leaves the
previous revision.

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