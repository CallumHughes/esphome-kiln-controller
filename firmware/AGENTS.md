# firmware: ESPHome `kiln_api` component

## Layout

```
firmware/
  components/kiln_api/       the ESPHome component (path and flat layout fixed, see below)
    __init__.py              YAML config schema and codegen
    kiln_api.h / .cpp        KilnApi: setup, the 1 s update() loop, climate calls, /kiln/state JSON
    kiln_api_http.cpp        KilnApi's /kiln/* request handlers and body buffering
    json_converters.h        ArduinoJson converters for std::vector / std::array
    schedule_runner.h / .cpp ScheduleRunner: ramp/hold/step logic and validation. No ESPHome includes.
  test/                      host tests (CMake + doctest), not part of the firmware
    unit/                    ScheduleRunner, one behaviour per case
    simulation/              whole firings driven by a thermal model
    regression/              ScheduleRunner vs the pre-refactor logic, tick for tick
    support/                 test-only helpers: KilnApi stand-in, thermal model, legacy logic
  example_kiln_api.yml       example device config
```

Rules that fix the layout:
- ESPHome copies only the files directly in `components/kiln_api/`, not subfolders, so component sources stay flat there. Group them by filename prefix instead.
- Devices pull `path: firmware/components` from GitHub, so that path must not move.
- Anything ESPHome-free goes in its own file so `test/` can build it. Keep `schedule_runner.*` that way.

The component drives the PID climate with id `kiln`. That id is hardcoded, as `example_kiln_api.yml` notes.

It targets ESP32 with ESP-IDF only: the HTTP code uses `web_server_idf`'s request API (`url_to`, `beginResponse` with `std::string`), so ESP8266/Arduino builds fail. The example config is an M5Stack AtomS3 (ESP32-S3) with a KMeter-ISO on I2C.

## API (all under `/kiln/`)

- `GET /kiln/state`: JSON from `KilnApi::get_state()`, with an `ETag` header.
- `POST /kiln/schedule`: body `{name, schedule: [[ramp °C/h, target °C, hold min], ...]}`, parsed in `handle_schedule_request`, checked by `ScheduleRunner::validate_step`. Limits: ramp 1–9999, target 1–1400, hold 0–43200, not empty. A rejected request must leave any running schedule untouched.
- `POST /kiln/schedule/cancel`.
- Keep the request/response shapes, limits and `reason` strings in step with `packages/contract` (`src/index.ts` and its fixtures).

## ESPHome constraints

- Needs ESPHome ≥ 2026.7.0. That's the first release where `web_server_idf` passes JSON POST bodies to `handleBody()`.
- `web_server_idf` only sends a fixed set of status codes: 200/404/409, plus 204/400/401/422 from 2026.7. Any other code becomes a 500. Don't send 304. Errors currently go out as 500 with `{status:"error", reason}`. The comments in `kiln_api.cpp` explain why.
- Mode changes go through `pending_mode_` plus a countdown in `update()`, so the HTTP response can flush first. Keep that pattern.
- `update()` runs every second (`PollingComponent(1000)`). `ScheduleRunner::tick()` ramp maths assumes that 1 s tick.

## Building

- Both compile scripts run a pinned ESPHome through `uvx` (needs `uv`; the first run downloads ESPHome, PlatformIO and the ESP-IDF toolchain). The version is in `package.json`. Change it in both scripts together, and keep it at or above the `require_esphome_version` in `__init__.py`.
- `pnpm --filter firmware compile:local` (root: `pnpm firmware:compile:local`) compiles this working tree. `scripts/write-local-config.mjs` writes `build/example_kiln_api.local.yml`, the example config with its `kiln_api` source switched to `components/`. Use this to check changes.
- `pnpm --filter firmware compile` (root: `pnpm firmware:compile`) compiles `example_kiln_api.yml` as is. Its `external_components` pulls `kiln_api` from GitHub `main`, **not this working tree**. Don't commit device-specific configs: `*.local` and `secrets.yaml` are gitignored.
- `pnpm --filter firmware test` configures, builds and runs `test/` (needs `cmake` and a C++17 compiler; doctest is fetched by CMake). Output goes to `test/build/`, which is gitignored. CI runs it through `pnpm -r test`.
- Changing `schedule_runner.cpp`: the unit and simulation tests must pass. The regression test pins the old behaviour; if a change is meant to alter firing behaviour, delete `test/regression/` and `test/support/legacy_update.h` in the same PR and say so.
- Biome and the TypeScript checks don't cover this folder.
