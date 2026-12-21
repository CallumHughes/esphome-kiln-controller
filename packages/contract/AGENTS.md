# packages/contract: the kiln_api JSON contract

`@esphome-kiln-controller/contract`, source-only (exports `src/index.ts`, no build step).

- `src/index.ts`: zod schemas and inferred types for `GET /kiln/state` (`KilnState`, with `Recovery`), `GET /kiln/firing` (`FiringRecord`), `POST /kiln/schedule` (`ScheduleRequest`, `ScheduleStep`), `POST /kiln/recovery/resume` (`ResumeRequest`) and the `{status}` responses. `LIMITS` and `ERROR_REASONS` mirror `firmware/components/kiln_api/json_contract.cpp` and `schedule_runner.*` exactly, and `FIRING_RECORD_LIMITS` mirrors `firing_recorder.h`.
- `ScheduleRequest` reports issues in the firmware's check order, with the firmware's `reason` strings as messages: `scheduleRequestError(body)` returns what the device would answer. The fixture test checks this. Keep it true when changing the schema; the simulator (#6) relies on it.
- `fixtures/`: `state/`, `firing/` (`GET /kiln/firing`; `cooling-since-<n>` is `cooling` read with that `since`, and `more` is a full first page), `schedule-request/` (valid), `schedule-error/` (`{request, response}`), `response/`, `resume/requests.json` (`POST /kiln/recovery/resume` bodies with the `id` or `reason` the firmware gives). Every fixture is checked against both the zod schema and the generated JSON Schema.
- `json-schema/*.json`: generated, draft-07, committed for non-TS consumers such as `firmware/test/contract`. Run `pnpm --filter @esphome-kiln-controller/contract generate` after changing a schema; a test fails if they're stale. Biome skips this folder.
- Import `stepsHash` from `@esphome-kiln-controller/contract/steps-hash` to compute the unsigned 32-bit fingerprint without loading zod. Empty steps hash to zero. Otherwise start at 2166136261 and XOR each integer in order into the hash, multiplying by 16777619 modulo 2³² after each integer. The name is excluded.
- Consumers import types with `import type` so zod isn't bundled into `apps/web`'s `index.js`.

## Strictness decisions (#17)

How strict the contract is compared with the firmware, and why. Change one only together with the firmware and fixtures.

1. **Responses are strict; the request is not.** `KilnState`, `OkResponse` and `ErrorResponse` are `z.strictObject` (`additionalProperties: false`), so an unknown or renamed state field fails #4's check. A new state field therefore goes into the contract first: today only tests parse state at runtime, and `apps/web` imports types only. `ScheduleRequest` allows extra keys because the firmware ignores them, and its JSON Schema is generated with `io: "input"` to match.
2. **State carries schedule summaries.** Both `schedule` and `last_firing.schedule` require exactly `name` and `steps_hash`. Recovery and `GET /kiln/firing` retain full steps. When idle, `step` and `schedule.steps_hash` must both be zero (zod-only). A nonempty schedule can also hash to zero. Use `running` to determine activity. Checking a running step against the schedule length requires the full steps.
3. **Requests: the firmware is as strict as the contract.** It used to truncate fractions with `as<int>()` (`1.5` → ramp 1, `0.5` → hold 0), read `"5"` or `null` as 0, and accept any `name` that was present, `null` included. Now `parse_schedule_request()` rejects:
   - a `name` that is present but not a string, with `ERROR_REASONS.name`;
   - a schedule value that isn't a whole number, with that value's range reason, as `boundedInt` does. `100.0` and `1e2` are whole numbers and accepted on both sides.

   It checks `name` before `schedule`, matching the order of zod's issues. The `schedule-error/name-*`, `*-fraction`, `hold-string`, `hold-null` and `target-boolean` fixtures, and `schedule-request/whole-number-floats`, pin this down.
4. **`target_temperature` is not nullable.** The firmware sets it only to 0 (reset) or to a reading it has checked is not NaN (start). At boot, ESPHome's PID climate (2026.12.1) either restores the saved setpoint through a `ClimateCall`, which drops a NaN target, or uses `default_target_temperature`, which the config requires. Confirmed on a real kiln: it was `0` right after a power cycle ([log](../../docs/device-tests/2026-12-20-boot-target-temperature.md)). If a real device ever sends `null` here, make it `z.number().nullable()` like `temperature`.

5. **`recovery` is never omitted.** It is `null` without an interrupted firing, so the strict schema still catches a missing field. Three of its rules are zod-only, like decision 2: `recovery` is null while `running`; `eligible` exactly when `reasons` is empty; and `checkpoint` is null exactly when `reasons` includes `checkpoint_damaged` (`checkpoint.step` must also be within the snapshot's steps). `firmware/test/contract` checks them on states of a firing under review. `reasons` and `reset_reason` are enums: a new code is a contract change on both sides (`RECOVERY_REASONS` and `RESET_REASONS`, `firing_recovery.cpp`).

6. **`id` is always present.** The firing's id while `running`, at least 1; 0 when idle (zod-only rule, like decision 2; `firmware/test/contract` checks it on every state of its test firing). The firmware numbers every firing, including one it couldn't save for recovery, and a resumed firing keeps its `recovery.id` (`state/resumed-hold.json` continues `recovery-eligible-hold.json`). Ids are unique within a boot, and across boots only while the firing records work. Requests to start or cancel take no id: stopping must never depend on it.

7. **`FiringRecord` has no `since` or total.** The client already knows what it asked for, and `interval_s` tells it whether its copy is still good. Two rules are zod-only, like decision 2: `interval_s` is 60 × 2^n, and `samples` and `cooling.samples` together hold at most `FIRING_RECORD_LIMITS.page.samples`. Samples are °C to 0.1 with whole numbers written without `.0`, so `21` rather than `21.0`.

8. **`FiringRecord` is paged, 480 samples at most.** The device's HTTP server runs every request on one task, and a body bigger than the socket's send buffer (5,760 bytes) blocks it on a stalled client, so a long reply could delay `POST /kiln/schedule/cancel`. Don't raise the cap without checking a full page against that buffer. The device sends fewer than 480 when a long schedule needs the room, and answers 500 if fewer than 60 fit. So a page with `more` true has at least 60, and a whole record takes at most 42 pages. A client must still never assume a page's size. The simulator always sends full pages. While `more` is true, the client asks again with `since` plus the number of samples it received. If `interval_s` changes between pages, the samples were thinned and it starts again from 0. A page can end the firing's samples and begin the cooling's. Once the firing has ended, `cooling` is an object on every page, with `samples: []` until its turn.

## Checks

`pnpm --filter @esphome-kiln-controller/contract test` (vitest) and `check-types`.

The firmware tests (`pnpm --filter firmware test`) read `fixtures/` and `json-schema/` too, and fail if the firmware's JSON no longer matches. Run them after changing a fixture or a schema.
