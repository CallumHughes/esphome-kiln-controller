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
ramp, hold or cancel behaviour changes. No release has been tagged yet. The
[2026-12-21 glaze firing](2026-12-21-glaze-firing.md) completed a whole schedule on
`129c10a`, which covers the ramps, holds and completion. This is still owed:

- **Recovery with the heater disconnected**
  ([#55](https://github.com/CallumHughes/esphome-kiln-controller/issues/55)),
  the cases the [2026-12-22 tests](2026-12-22-recovery-and-sensor-loss.md) left:
  - Send cancel during a fault shutdown. Check that a successful response
    survives reboot, and that a subsequent start gets its own id and
    checkpoint.
  - Boot from a checkpoint that had no time. Recovery should stay refused with
    `time_unavailable` after NTP syncs.

- **Firing trace**
  ([#105](https://github.com/CallumHughes/esphome-kiln-controller/issues/105)),
  on a build with `measure_state_requests: true`:
  - With a stalled client: once the trace is over 8 hours long, so a page is
    full, load it page after page from one client and drop that client's Wi-Fi
    mid-request. At once, send Stop from another client. It should be
    acknowledged and the heater turned off as promptly as with no stalled
    client, not seconds later. Repeat a few times, as the drop has to land
    during a reply, and record each time.
  - Repeat the procedure of the
    [`/kiln/state` log](2026-12-20-state-heap-latency.md) (40-step schedule,
    1 then 3 clients) and compare the `State:` lines with it.
  - Compare the time Status estimates for the opening threshold with when the
    kiln gets there, leaving it closed until then. In the
    [2026-12-21 glaze firing](2026-12-21-glaze-firing.md) the estimate for 60 °C was
    good from about 200 °C down, but opening the kiln at 60 °C
    spoiled the comparison for 50 °C. Record the room temperature too.

- **Last firing's details**
  ([#126](https://github.com/CallumHughes/esphome-kiln-controller/issues/126)):
  after a short firing, check that Last firing shows its name, start details,
  peak, steps and chart. Reboot and check them again.

- **Log tidy-up**: read the device log of a short firing with a hold. It should
  have one line each for the start, the hold, each step but the last, and the
  finish, and nothing every second.

- **Home Assistant events**, on a config with the `event` entity. Check in Home
  Assistant that each event arrives once:
  - A short firing with a hold, left to cool: `started`, `hold_started`,
    `completed`, `ready_to_open`. Then `cancelled` for one that is stopped.
  - With the heater disconnected, unplug the thermocouple mid-firing: `fault`.
  - With the heater disconnected, cut the power mid-firing, then resume:
    `resumed`.
  - Disconnect Home Assistant, stop a firing, wait a few seconds, then
    reconnect: no `cancelled`. Repeat with the thermocouple unplugged and the
    heater disconnected: no `fault`, and the example automation doesn't run.

Add an item whenever a merged change needs a firing. Remove it once a log
covers it, and list that log below.

## Logs

| Date       | Test                                                                                             | Verifies                                                                                                                                                                                                                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-20 | [Schedule library on the device](2026-12-20-library-acceptance.md)                               | [#37](https://github.com/CallumHughes/esphome-kiln-controller/issues/37)                                                                                                                                                                                                                                   |
| 2026-12-20 | [NVS storage and save time](2026-12-20-nvs-storage.md)                                           | [#37](https://github.com/CallumHughes/esphome-kiln-controller/issues/37)                                                                                                                                                                                                                                   |
| 2026-12-20 | [Power cuts during library saves](2026-12-20-library-power-cuts.md)                              | [#37](https://github.com/CallumHughes/esphome-kiln-controller/issues/37)                                                                                                                                                                                                                                   |
| 2026-12-20 | [`target_temperature` after boot](2026-12-20-boot-target-temperature.md)                         | [#17](https://github.com/CallumHughes/esphome-kiln-controller/issues/17)                                                                                                                                                                                                                                   |
| 2026-12-20 | [`/kiln/state` heap and latency during a firing](2026-12-20-state-heap-latency.md)               | [#104](https://github.com/CallumHughes/esphome-kiln-controller/issues/104)                                                                                                                                                                                                                                 |
| 2026-12-21 | [Full glaze firing, cooling and reboot](2026-12-21-glaze-firing.md)                              | [#55](https://github.com/CallumHughes/esphome-kiln-controller/issues/55), [#69](https://github.com/CallumHughes/esphome-kiln-controller/issues/69), [#100](https://github.com/CallumHughes/esphome-kiln-controller/issues/100), [#105](https://github.com/CallumHughes/esphome-kiln-controller/issues/105) |
| 2026-12-22 | [Power cuts, recovery, Stop and losing the thermocouple](2026-12-22-recovery-and-sensor-loss.md) | [#55](https://github.com/CallumHughes/esphome-kiln-controller/issues/55), [#69](https://github.com/CallumHughes/esphome-kiln-controller/issues/69), [#105](https://github.com/CallumHughes/esphome-kiln-controller/issues/105), [#133](https://github.com/CallumHughes/esphome-kiln-controller/pull/133)   |
