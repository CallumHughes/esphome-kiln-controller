# firmware: ESPHome `kiln_api` component

C++ external component in `components/kiln_api/`:
- `__init__.py`: config schema.
- `kiln_api.h` / `kiln_api.cpp`: HTTP handler plus the control loop.

The component drives the PID climate with id `kiln`. That id is hardcoded, as `example_kiln_api.yml` notes.

## API (all under `/kiln/`)

- `GET /kiln/state`: JSON from `KilnApi::get_state()`, with an `ETag` header.
- `POST /kiln/schedule`: body `{name, schedule: [[ramp °C/h, target °C, hold min], ...]}`, validated in `handle_schedule_request`. Limits: ramp 1–9999, target 1–1400, hold 0–43200, not empty. A rejected request must leave any running schedule untouched.
- `POST /kiln/schedule/cancel`.
- Keep the request/response shapes, limits and `reason` strings in step with `packages/contract` (`src/index.ts` and its fixtures).

## ESPHome constraints

- Needs ESPHome ≥ 2026.7.0. That's the first release where `web_server_idf` passes JSON POST bodies to `handleBody()`.
- `web_server_idf` only sends a fixed set of status codes: 200/404/409, plus 204/400/401/422 from 2026.7. Any other code becomes a 500. Don't send 304. Errors currently go out as 500 with `{status:"error", reason}`. The comments in `kiln_api.cpp` explain why.
- Mode changes go through `pending_mode_` plus a countdown in `update()`, so the HTTP response can flush first. Keep that pattern.
- `update()` runs every second (`PollingComponent(1000)`). Ramp maths assumes that 1 s tick.

## Building

- `pnpm --filter firmware compile` (or the root `pnpm firmware:compile`) compiles `example_kiln_api.yml`. That config's `external_components` pulls `kiln_api` from GitHub `main`, **not this working tree**. To test local changes, point a copy of the config at `{type: local, path: components}`. Don't commit device-specific configs: `*.local` and `secrets.yaml` are gitignored.
- There are no host-side tests yet. Issue #3 splits the control loop out into a testable `ScheduleRunner`.
- Biome and the TypeScript checks don't cover this folder.
