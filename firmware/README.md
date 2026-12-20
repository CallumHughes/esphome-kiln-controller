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

Update only while the kiln is idle. Flashing reboots the device, which ends a
firing and loses its progress. The device doesn't check this for you.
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
This storage does not preserve firing progress.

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