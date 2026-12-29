# firmware: ESPHome `kiln_api` component

## Layout

```
firmware/
  components/kiln_api/       the ESPHome component (path and flat layout fixed, see below)
    __init__.py              YAML config schema and codegen
    kiln_api.h / .cpp        KilnApi: setup, the 1 s update() loop, climate calls, /kiln/state JSON
    kiln_api_http.cpp        KilnApi's /kiln/* request handlers and body buffering
    json_contract.h / .cpp   the /kiln/* JSON: state body, schedule request parsing, response bodies. ArduinoJson only, no other ESPHome.
    json_converters.h        ArduinoJson converters for std::vector / std::array
    schedule_runner.h / .cpp ScheduleRunner: ramp/hold/step logic, resume and validation. No ESPHome includes.
    schedule_library.h / .cpp ScheduleLibrary: the saved schedules (#37). No ESPHome includes.
    firing_store.h / .cpp    FiringStore: the running firing's checkpoint, for recovery after a reset (#55). No ESPHome includes.
    firing_recorder.h / .cpp FiringRecorder: the measured firing and cooling trace behind GET /kiln/firing (#105). No ESPHome includes.
    firing_recovery.h / .cpp check_recovery(): when an interrupted firing may resume. No ESPHome includes.
    firing_events.h / .cpp   FiringEvents: which events Home Assistant is sent, and when. No ESPHome includes.
    event.py                 the `event` platform that sends them
    record_codec.h           RecordStorage and the format byte + CRC-32 framing every flash record uses
    record_nvs.h / .cpp      RecordStorage on ESP-IDF NVS, one namespace each for the library, the firing and its trace
  test/                      host tests (CMake + doctest), not part of the firmware
    unit/                    ScheduleRunner, ScheduleLibrary, FiringStore, check_recovery(), FiringRecorder and FiringEvents, one behaviour per case
    simulation/              whole firings driven by a thermal model, including power cuts and resumes
    contract/                json_contract.cpp vs packages/contract's fixtures and JSON Schema
    support/                 test-only helpers: KilnApi stand-ins (harness.h for the runner, controller.h for checkpoints, recovery and the trace, recorder_rig.h for the recorder alone), MemoryStorage with flash faults, thermal model
  devices/example_kiln_api.yml  example device config
  devices/local/               private configs copied by Orca (gitignored)
```

Rules that fix the layout:
- ESPHome copies only the files directly in `components/kiln_api/`, not subfolders, so component sources stay flat there. Group them by filename prefix instead.
- Devices pull `path: firmware/components` from GitHub, so that path must not move.
- Anything ESPHome-free goes in its own file so `test/` can build it. Keep `schedule_runner.*` that way, and `json_contract.*` and `json_converters.h` free of everything but ArduinoJson. `json_converters.h` uses `__has_include` to take ArduinoJson through ESPHome's `json_util.h` on the device, or bare on the host.

The component drives the PID climate with id `kiln`. That id is hardcoded, as `devices/example_kiln_api.yml` notes.

It targets ESP32 with ESP-IDF only: the HTTP code uses `web_server_idf`'s request API (`url_to`, `beginResponse`), so ESP8266/Arduino builds fail. The example config is an M5Stack AtomS3 (ESP32-S3) with a KMeter-ISO on I2C.

## API (all under `/kiln/`)

- `GET /kiln/state`: JSON from `KilnApi::get_state()`, written by `write_state()` in `json_contract.cpp`. No `ETag`: the reading changes while idle without a state change. Its `id` is `firing_id_` while running, else 0. `last_firing` is only the id, end time and outcome; the rest of the summary is in `/kiln/firing`. `FiringStore::begin()` always returns an id, also when the snapshot wasn't saved or the store is disabled; `recorded()` says whether checkpoints may be written for it, and ending an unrecorded firing writes nothing. Resume reuses the recovery's id.
- `GET /kiln/firing?since=<n>`: one firing's schedule, start and end details and measured trace, written by `write_firing_record()` straight into one `malloc()`ed block. Read "Firing trace" in `README.md` first. A reply is one page: at most 480 samples, and fewer when `fit_firing_page()` needs to keep the body within `FIRING_BODY_BUDGET`, so a stalled client can't hold the HTTP task and delay a stop. If 60 samples don't fit (`TRACE_PAGE_MIN_SAMPLES`), it's refused with a 500. A new field also needs room in `firing_record_bound()`, whose 360 `apps/simulator/src/app.ts` copies. `FiringRecordView::end` is null for a running or interrupted firing, and the summary's end otherwise, even when the trace is empty. Don't raise the budget or add response headers without redoing its arithmetic in `json_contract.h`. `kiln_api.cpp` checks the send buffer size at compile time.
- **The trace recorder must never block, delay or fail a firing or a stop.** `begin()`, `offer()`, `resume()`, `end()` and `discard()` change RAM only and don't allocate. Call `end()` after the heater is told to stop, and `discard()` only once `cancel()` succeeded. All its flash work is in `service()`, at most one write or erase per call, which `update()` runs after `control_()` whichever way that returned. Use it only with `control_mutex_` held, and send responses after unlocking. `apps/simulator/src/firing-recorder.ts` is a port of it: change them together. `firing_recorder_test.cpp` has the shared cases, checked by name by the parity test; flash faults and the byte format go in `firing_recorder_flash_test.cpp`.
- `POST /kiln/schedule`: body `{name, schedule: [[ramp °C/h, target °C, hold min], ...]}`, parsed by `parse_schedule_request()` in `json_contract.cpp`, checked by `ScheduleRunner::validate_step`. Limits: ramp 1–9999, target 1–1400, hold 0–43200, not empty. `name` must be a string, and each schedule value a whole number (never truncated or read as 0). A rejected request must leave any running schedule untouched. A valid schedule sent while one runs is refused with 409 `schedule already running` (checked after validation): there is no override, so a client must `POST /kiln/schedule/cancel` first.
  While an interrupted firing awaits review it's refused with 409 `interrupted firing awaiting review`, also after validation.
- `POST /kiln/schedule/cancel`. Takes no id and stops whatever runs: never make stopping depend on the firing id. Also discards an interrupted firing. It acknowledges only a verified end record or verified removal of both progress copies. If both fail, cancel returns 500 and can be retried. A pending stop also blocks new starts.
- `POST /kiln/recovery/resume`: body `{id}` (`parse_resume_request()`), checked by `check_recovery()`. Refused with 409 `no interrupted firing`, `interrupted firing has changed` or `recovery not available`. `GET /kiln/state`'s `recovery` field reports the interrupted firing and why it can't resume.
- **Never heat on an old reading.** The PID keeps its last reading and output when the sensor goes silent, so use `fresh_reading_()`, not `kiln_->current_temperature`, to decide whether to start or resume. `update()` ends a firing, and any other HEAT, once `reading_.lost()`. Read "Losing the thermocouple reading" in `README.md` first.
- Firing recovery is safety code: read "Firing recovery" in `README.md` first. `setup()` must switch the PID climate OFF (it restores its saved mode, or picks HEAT), and `update()` keeps it OFF while a firing awaits review. Nothing heats without a start or a confirmed resume. Recovery never runs on its own.
- `test/support/controller.h` mirrors what `KilnApi` does with the `FiringStore` and `FiringRecorder`. `apps/simulator/src/kiln.ts` does too. Change all three together.
- Keep the request/response shapes, limits and `reason` strings in step with `packages/contract` (`src/index.ts` and its fixtures). `test/contract` fails if they drift: it writes every state fixture back through `write_state()`, checks the states of a test firing and of a firing under review against `json-schema/KilnState.json`, and writes every firing fixture back through `write_firing_record()`, and runs every request fixture through `parse_schedule_request()`, `parse_resume_request()` and `ScheduleRunner::validate()`.

## Home Assistant events

Read "Home Assistant events" in `README.md` first. Record an event through `events_` with `control_mutex_` held, after the heater has been told to stop. Only `update()` sends them, and only after it releases `control_mutex_`: HTTP handlers run on another task and must not touch entities, and an `on_event` automation may call `fault_shutdown()`, which takes the mutex. Keep the names in `firing_event_name()` and `event.py` the same; a host test checks them. `test/support/controller.h` mirrors where events are recorded. The simulator doesn't have them.

## ESPHome constraints

- Needs ESPHome ≥ 2026.12.0, the series CI compiles. `web_server_idf` passes JSON POST bodies to `handleBody()` since 2026.7.0.
- `web_server_idf` only sends 200/204/400/401/404/409/422 on 2026.7. Any other code becomes a 500. Don't send 304. Rejected schedules are 409 (no sensor reading, or a schedule already running), 400 (body not delivered whole) or 422 (invalid schedule), with `{status:"error", reason}`.
- `GET /kiln/state`, `/kiln/schedules` and `/kiln/firing` responses aren't copied: `send_json()` in `kiln_api_http.cpp` passes `beginResponse()` a pointer to the body, which works because `send()` writes it with `httpd_resp_send()` before it returns. Recheck both on every ESPHome bump. `get_state()` returns ESPHome's `SerializationBuffer`. Converting it to `std::string` copies it.
- `measure_state_requests: true` defines `KILN_API_MEASURE_STATE`, which compiles in per-minute DEBUG logs of `GET /kiln/state` build and send time and free heap (#104). It also logs each `GET /kiln/firing`, the trace's flash operations per minute, and its boot load time in `dump_config()` (#105). It's for device test builds only and is off by default. Keep its build/send split and the `State:` line if `handle_state_request()` changes, so later runs compare with `docs/device-tests/`.
- Mode changes go through `pending_mode_` plus a countdown in `update()`, so the HTTP response can flush first. Keep that pattern.
- Log events, not ticks: nothing that prints every second of a firing, as `GET /kiln/firing` has the temperatures. One line per event, with steps counted from 1 as in the UI. `apps/simulator/src/kiln.ts` copies the messages: change both.
- `update()` runs every second (`PollingComponent(1000)`). `ScheduleRunner::tick()` ramp maths assumes that 1 s tick.

## Building

- Both compile scripts run a pinned ESPHome through `uvx` (needs `uv`; the first run downloads ESPHome, PlatformIO and the ESP-IDF toolchain). The version is in `package.json`. Change it in both scripts together, and keep it at or above the `require_esphome_version` in `__init__.py`.
- `pnpm --filter firmware compile:local` (root: `pnpm firmware:compile:local`) compiles this working tree. `scripts/write-local-config.mjs` writes `build/example_kiln_api.local.yml`, the example config with its `kiln_api` source switched to `components/`. Use this to check changes. CI runs it in `.github/workflows/firmware.yml`, which `ci.yml` calls on `main` and on PRs that change `firmware/` (not `test/` or Markdown), either workflow, or the root pnpm and Node files. That workflow caches the toolchains under the ESPHome version it reads from the `esphome==` pin in `package.json`, so keep that pin's form.
- `pnpm --filter firmware compile` (root: `pnpm firmware:compile`) compiles `devices/example_kiln_api.yml` as is. Its `external_components` pulls `kiln_api` from GitHub `main`, **not this working tree**. Don't commit device-specific configs: `*.local` and `secrets.yaml` are gitignored.
- `pnpm --filter firmware test` configures, builds and runs `test/` (needs `cmake` and a C++17 compiler; CMake fetches doctest and ArduinoJson). The ArduinoJson version and its `ARDUINOJSON_*` options in `test/CMakeLists.txt` match ESPHome's json component: check them when bumping ESPHome. Output goes to `test/build/`, which is gitignored. CI runs it in the `firmware-test` job of `ci.yml`, which a PR skips unless it changes `firmware/`, `packages/contract/`, `ci.yml` or the root pnpm and Node files. Keep a number on `--parallel`: without one, every file compiles at once.
- `test/contract` checks JSON Schema with a small checker of its own that knows only the keywords the contract's schemas use. If the contract starts using a new keyword, the test fails with a message naming it; add the check to `contract_test.cpp`.
- Changing `schedule_runner.cpp`: the unit and simulation tests must pass. `apps/simulator/src/schedule-runner.ts` is a TS port of it, tested with ports of `test/unit` and `test/simulation` under the same case names (a parity test checks the names): change them together. A change that alters firing behaviour also needs the unit cases that pin it updated, and a short real test firing before release, logged in `docs/device-tests/` (see the root `AGENTS.md`).
- Biome and the TypeScript checks don't cover this folder.
