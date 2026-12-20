# packages/contract: the kiln_api JSON contract

`@esphome-kiln-controller/contract`, source-only (exports `src/index.ts`, no build step).

- `src/index.ts`: zod schemas and inferred types for `GET /kiln/state` (`KilnState`), `POST /kiln/schedule` (`ScheduleRequest`, `ScheduleStep`) and the `{status}` responses. `LIMITS` and `ERROR_REASONS` mirror `firmware/components/kiln_api/json_contract.cpp` and `schedule_runner.*` exactly.
- `ScheduleRequest` reports issues in the firmware's check order, with the firmware's `reason` strings as messages: `scheduleRequestError(body)` returns what the device would answer. The fixture test checks this. Keep it true when changing the schema; the simulator (#6) relies on it.
- `fixtures/`: `state/`, `schedule-request/` (valid), `schedule-error/` (`{request, response}`), `response/`. Every fixture is checked against both the zod schema and the generated JSON Schema.
- `json-schema/*.json`: generated, draft-07, committed for non-TS consumers such as `firmware/test/contract`. Run `pnpm --filter @esphome-kiln-controller/contract generate` after changing a schema; a test fails if they're stale. Biome skips this folder.
- Consumers import types with `import type` so zod isn't bundled into `apps/web`'s `index.js`.

## Strictness decisions (#17)

How strict the contract is compared with the firmware, and why. Change one only together with the firmware and fixtures.

1. **Responses are strict; the request is not.** `KilnState`, `OkResponse` and `ErrorResponse` are `z.strictObject` (`additionalProperties: false`), so an unknown or renamed state field fails #4's check. A new state field therefore goes into the contract first: today only tests parse state at runtime, and `apps/web` imports types only. `ScheduleRequest` allows extra keys because the firmware ignores them, and its JSON Schema is generated with `io: "input"` to match.
2. **Two `KilnState` rules are zod-only**: `running` exactly when `schedule.steps` is not empty, and `step <= schedule.steps.length`. JSON Schema can't express them, so `json-schema/KilnState.json` leaves them out. `firmware/test/contract` checks both on every state of its test firing, next to the schema check.
3. **Requests: the firmware is as strict as the contract.** It used to truncate fractions with `as<int>()` (`1.5` → ramp 1, `0.5` → hold 0), read `"5"` or `null` as 0, and accept any `name` that was present, `null` included. Now `parse_schedule_request()` rejects:
   - a `name` that is present but not a string, with `ERROR_REASONS.name`;
   - a schedule value that isn't a whole number, with that value's range reason, as `boundedInt` does. `100.0` and `1e2` are whole numbers and accepted on both sides.

   It checks `name` before `schedule`, matching the order of zod's issues. The `schedule-error/name-*`, `*-fraction`, `hold-string`, `hold-null` and `target-boolean` fixtures, and `schedule-request/whole-number-floats`, pin this down.
4. **`target_temperature` is not nullable.** The firmware sets it only to 0 (reset) or to a reading it has checked is not NaN (start). At boot, ESPHome's PID climate (2026.12.1) either restores the saved setpoint through a `ClimateCall`, which drops a NaN target, or uses `default_target_temperature`, which the config requires. Confirmed on a real kiln on 2026-12-20: right after a power cycle, before any schedule ran, `/kiln/state` had `"target_temperature":0`. If a real device ever sends `null` here, make it `z.number().nullable()` like `temperature`.

## Checks

`pnpm --filter @esphome-kiln-controller/contract test` (vitest) and `check-types`.

The firmware tests (`pnpm --filter firmware test`) read `fixtures/` and `json-schema/KilnState.json` too, and fail if the firmware's JSON no longer matches. Run them after changing a fixture or a schema.
