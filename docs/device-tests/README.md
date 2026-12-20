# Device tests

Records of tests run on a real kiln: one file per test, named
`YYYY-MM-DD-topic.md`. Host tests, the simulator and Playwright cover the code.
These logs cover what only the hardware can show, and record which hardware and
firmware each result came from.

To add one, copy [`template.md`](template.md). Record the result even when the
test fails or is cut short. Where other docs rely on a result, they keep a
one-line summary and link here.

## Owed before the next release

`AGENTS.md` asks for a short test firing before release whenever scheduling,
ramp, hold or cancel behaviour changes. No release has been tagged yet, and no
logged firing records its firmware commit, so this is still owed:

- **Short supervised firing** on a build that includes `5e71301` (a ramp
  writes the step target, so a hold runs exactly there) and `f8c6739`
  ([#67](https://github.com/CallumHughes/esphome-kiln-controller/pull/67):
  a start is refused with 409 while a firing runs). Check that the ramp
  reaches each target, the hold runs at it, a second start is refused,
  and cancel turns the heater off.

Add an item whenever a merged change needs a firing. Remove it once a log
covers it, and list that log below.

## Logs

| Date       | Test                                                                     | Verifies                                                                 | Result                                    |
| ---------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------ | ----------------------------------------- |
| 2026-12-20 | [Schedule library on the device](2026-12-20-library-acceptance.md)       | [#37](https://github.com/CallumHughes/esphome-kiln-controller/issues/37) | Pass                                      |
| 2026-12-20 | [NVS storage and save time](2026-12-20-nvs-storage.md)                   | [#37](https://github.com/CallumHughes/esphome-kiln-controller/issues/37) | Measured; space doesn't limit the library |
| 2026-12-20 | [Power cuts during library saves](2026-12-20-library-power-cuts.md)      | [#37](https://github.com/CallumHughes/esphome-kiln-controller/issues/37) | Pass, 3 of 3                              |
| 2026-12-20 | [`target_temperature` after boot](2026-12-20-boot-target-temperature.md) | [#17](https://github.com/CallumHughes/esphome-kiln-controller/issues/17) | Pass: `0`, not `null`                     |
