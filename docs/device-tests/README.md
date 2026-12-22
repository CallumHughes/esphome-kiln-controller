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
`129c10a`, which covers the ramps, holds, completion and last-firing summary.
This is still owed:

- **Stop and refused starts**
  ([#67](https://github.com/CallumHughes/esphome-kiln-controller/pull/67),
  [#69](https://github.com/CallumHughes/esphome-kiln-controller/issues/69)).
  During a short supervised firing, check that a second start is refused with
  409, that Stop turns the heater off, and that the summary then says the firing
  was cancelled.

- **Ready to open**
  ([#69](https://github.com/CallumHughes/esphome-kiln-controller/issues/69)).
  Watch a cooling kiln cross the configured threshold. Check that the heater
  stays off, and that Ready to open appears only at or below the threshold.
  With the heater isolated and the kiln cold, interrupt sensor updates
  while polling. Verify the advisory becomes unknown within 30 seconds
  and only returns to ready after a fresh reading.

- **Boot and recovery with the heater disconnected**
  ([#55](https://github.com/CallumHughes/esphome-kiln-controller/issues/55)),
  on a build that includes firing recovery. Disconnect the SSR's load, or
  watch its LED instead of the element. Use the
  [template](template.md) and record the reset reason each cut gives:
  - Cut the power during a heating ramp, a cooling ramp and a hold. After each,
    check that the climate is OFF from boot onwards, including before WiFi
    connects, and that `/kiln/state` shows `recovery` with the right step,
    phase and hold left.
  - During review, set the climate to HEAT from Home Assistant. It should
    switch back to OFF within a second.
  - Resume each one. Check that the ramp restarts from the current reading and
    that a hold climbs back and then holds for the time left.
  - Cut the power straight after `POST /kiln/schedule/cancel` returns. No
    recovery should be offered.
  - Send cancel as a schedule completes and during a fault shutdown. Check
    that a successful response survives reboot, and that a subsequent start
    gets its own id and checkpoint.
  - Cut again after a resume. Recovery should be refused with `repeated_resets`.
  - Check `/kiln/state`'s `id`: at least 1 while firing, the same as
    `recovery.id` during review and after the resume, and 0 after cancel.
  - Boot with no network time. Recovery should be refused with
    `time_unavailable` until NTP syncs, then stay refused if the checkpoint
    had no time.
  - Note how long a checkpoint takes (the 1 s loop's "took a long time"
    warnings, if any).
- **Short supervised firing with a resume**, after the test above: start a
  short schedule with a hold after a cooling ramp. Interrupt the hold and
  resume below its target. Check that the kiln reheats at the step rate
  before counting down the remaining hold, then completes and switches off.
  Check the resume dialog shows the scheduled hold target and that Stop
  is available as soon as the kiln acknowledges the resume. Repeat the
  short firing and use Stop after resuming to verify the heater turns off.

- **Firing trace**
  ([#105](https://github.com/CallumHughes/esphome-kiln-controller/issues/105)),
  on a build with `measure_state_requests: true`. The recorder adds flash work
  to the 1 s loop and holds the control lock while it formats a body.
  - Run a short supervised firing of at least 20 minutes, so a chunk is
    written. Cut the power and resume it, let it finish, then reboot during the
    cooling. Check that `GET /kiln/firing` follows the readings, has `null`
    for the outage, and carries on cooling once the clock syncs.
  - Press Stop during a firing, including while the trace is being fetched.
    Check that the heater turns off as quickly as before.
  - With a stalled client: once the trace is over 8 hours long, so a page is
    full, load it page after page from one client and drop that client's Wi-Fi
    mid-request. At once, send Stop from another client. It should be
    acknowledged and the heater turned off as promptly as with no stalled
    client, not seconds later. Repeat a few times, as the drop has to land
    during a reply, and record each time.
  - Repeat the procedure of the
    [`/kiln/state` log](2026-12-20-state-heap-latency.md) (40-step schedule,
    1 then 3 clients) and compare the `State:` lines with it.
  - Record the `Firing:` lines (build, send, body size, free heap, largest
    block) for full pages, the `Trace:` flash operation times
    and any "took a long time" warnings.
  - Record the `Trace: loaded in` time printed when a log client connects,
    after a boot with a stored trace.
  - Compare the time Status estimates for the opening threshold with when the
    kiln gets there, leaving it closed until then. In the
    [2026-12-21 glaze firing](2026-12-21-glaze-firing.md) the estimate for 60 °C was
    good from about 200 °C down, but opening the kiln at 60 °C
    spoiled the comparison for 50 °C. Record the room temperature too.

Add an item whenever a merged change needs a firing. Remove it once a log
covers it, and list that log below.

## Logs

| Date       | Test                                                                               | Verifies                                                                                                                                                                                                                                                                                                   | Result                                                             |
| ---------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| 2026-12-20 | [Schedule library on the device](2026-12-20-library-acceptance.md)                 | [#37](https://github.com/CallumHughes/esphome-kiln-controller/issues/37)                                                                                                                                                                                                                                   | Pass                                                               |
| 2026-12-20 | [NVS storage and save time](2026-12-20-nvs-storage.md)                             | [#37](https://github.com/CallumHughes/esphome-kiln-controller/issues/37)                                                                                                                                                                                                                                   | Measured; space doesn't limit the library                          |
| 2026-12-20 | [Power cuts during library saves](2026-12-20-library-power-cuts.md)                | [#37](https://github.com/CallumHughes/esphome-kiln-controller/issues/37)                                                                                                                                                                                                                                   | Pass, 3 of 3                                                       |
| 2026-12-20 | [`target_temperature` after boot](2026-12-20-boot-target-temperature.md)           | [#17](https://github.com/CallumHughes/esphome-kiln-controller/issues/17)                                                                                                                                                                                                                                   | Pass: `0`, not `null`                                              |
| 2026-12-20 | [`/kiln/state` heap and latency during a firing](2026-12-20-state-heap-latency.md) | [#104](https://github.com/CallumHughes/esphome-kiln-controller/issues/104)                                                                                                                                                                                                                                 | Measured: about 4 ms and under 1 KB a poll, about 250 KB heap free |
| 2026-12-21 | [Full glaze firing, cooling and reboot](2026-12-21-glaze-firing.md)                | [#55](https://github.com/CallumHughes/esphome-kiln-controller/issues/55), [#69](https://github.com/CallumHughes/esphome-kiln-controller/issues/69), [#100](https://github.com/CallumHughes/esphome-kiln-controller/issues/100), [#105](https://github.com/CallumHughes/esphome-kiln-controller/issues/105) | Pass for what it covers; Stop, resume and sensor loss not tested   |
