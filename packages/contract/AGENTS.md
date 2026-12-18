# packages/contract: the kiln_api JSON contract

`@esphome-kiln-controller/contract`, source-only (exports `src/index.ts`, no build step).

- `src/index.ts`: zod schemas and inferred types for `GET /kiln/state` (`KilnState`), `POST /kiln/schedule` (`ScheduleRequest`, `ScheduleStep`) and the `{status}` responses. `LIMITS` and `ERROR_REASONS` mirror `handle_schedule_request` in `firmware/components/kiln_api/kiln_api.cpp` exactly.
- `ScheduleRequest` reports issues in the firmware's check order, with the firmware's `reason` strings as messages: `scheduleRequestError(body)` returns what the device would answer. The fixture test checks this. Keep it true when changing the schema; the simulator (#6) relies on it.
- `fixtures/`: `state/`, `schedule-request/` (valid), `schedule-error/` (`{request, response}`), `response/`. Every fixture is checked against both the zod schema and the generated JSON Schema.
- `json-schema/*.json`: generated, draft-07, committed for non-TS consumers (#4). Run `pnpm --filter @esphome-kiln-controller/contract generate` after changing a schema; a test fails if they're stale. Biome skips this folder.
- Consumers import types with `import type` so zod isn't bundled into `apps/web`'s `index.js`.

## Checks

`pnpm --filter @esphome-kiln-controller/contract test` (vitest) and `check-types`.
