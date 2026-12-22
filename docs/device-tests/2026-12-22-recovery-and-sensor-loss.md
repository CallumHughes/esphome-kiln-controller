# Power cuts, recovery, Stop and losing the thermocouple

- **Date:** 2026-12-22 (times below are UTC)
- **Board:** M5Stack AtomS3 (ESP32-S3), KMeter-ISO, SSR
- **Partition table:** not recorded
- **ESPHome / ESP-IDF:** 2026.12.2 / not recorded. The repository still pins
  2026.12.1
- **Firmware:** two builds, both with `measure_state_requests: true`:
  - **A:** `ref: main`, built 10:16:51, when `main` was at `bdb19cd`
  - **B:** `ref: CallumHughes/reset-pid-integral-on-start`, built 11:05:33, when
    the branch was at `6e4851a`
    ([#133](https://github.com/CallumHughes/esphome-kiln-controller/pull/133))
- **Verifies:** the rest of
  [#55](https://github.com/CallumHughes/esphome-kiln-controller/issues/55),
  parts of
  [#69](https://github.com/CallumHughes/esphome-kiln-controller/issues/69) and
  [#105](https://github.com/CallumHughes/esphome-kiln-controller/issues/105),
  and #133

## Procedure

Scripts drove the HTTP API and logged `/events` and the device log. The power
and the thermocouple unit were switched and unplugged by hand.

1. **Build A, heater disconnected.** Measure requests, then cut the power during
   a heating ramp, again after resuming it, during a cooling ramp and during a
   hold. Try to start, resume and turn the climate on during review. Press Stop
   under different conditions. Unplug the KMeter while idle and mid-firing.
2. **Build B, heater disconnected.** Heat after 90 s idle, unplug the KMeter
   mid-firing, and cut the power just after a cancel.
3. **Build B, heater connected, supervised, kiln empty.** A script cancelled
   above 130 °C; it never had to.
   - Firing 1: 200 °C/h to 100 °C, then 100 °C/h down to 90 °C and hold 15 min.
     Cut the power in the hold, resume from the Status page, let it finish, and
     reboot while it cools.
   - Firing 2: 200 °C/h to 25 °C above the current reading. Cut the power,
     resume, then Stop while the climate is heating.

## Results

### Power cuts with the heater disconnected (build A)

The reset reason was `power_on` and the climate was `OFF` after every cut. The
SSR's LED stayed off during boot.

| Cut during       | Recovery                                       | Then                                           |
| ---------------- | ---------------------------------------------- | ---------------------------------------------- |
| Heating ramp     | Refused with `time_unavailable`, then eligible | Resumed, ramping from the current reading      |
| The resumed ramp | Refused with `repeated_resets`                 | Resume gave 409; discarding it worked          |
| Cooling ramp     | Eligible                                       | Resumed, ramping down from the current reading |
| Hold             | Eligible, 479 s left                           | Resumed with 7 min 59 s of hold                |

- During review, turning the climate to HEAT was reversed in about 20 ms from the
  web page and about 1 s from Home Assistant. A new start and a resume with the
  wrong id both gave 409.
- `id` was the same during the firing, its review and after the resume, went to
  0 after a cancel, and was new for each start.

### Stop and cancel with the heater disconnected (build A)

- A second start gave 409 `schedule already running`.
- With the climate calling for heat, it was `OFF` about 0.4 s after Stop.
- With two clients fetching the trace in a loop (139 fetches, all 200), it was
  `OFF` 60 ms after the cancel was logged.
- A cancel between "schedule complete" and the end of the firing was recorded as
  `cancelled`, and still was after a software reboot.

### Losing the thermocouple (heater disconnected)

| KMeter unplugged | Build A                                            | Build B                                                    |
| ---------------- | -------------------------------------------------- | ---------------------------------------------------------- |
| While idle       | `opening.phase` was `unknown` after 30.3 s         | Not repeated                                               |
| During a firing  | **Failed:** still `HEATING` 96 s after the reading | `OFF` 30 s after the last reading, firing ended as `fault` |

On build A the firing would have gone on calling for heat until someone pressed
Stop. On build B a start was refused with 409 `temperature sensor not ready`
while the unit was unplugged, and nothing restarted when it was plugged back in.

### Heat after idling (heater disconnected)

The PID's integral builds up while the climate is off. Time from HEAT mode to
`HEATING`:

| Build | Idle before      | Delay |
| ----- | ---------------- | ----- |
| A     | None, fresh boot | 2 s   |
| A     | 45 s             | 6 s   |
| B     | 90 s             | 2 s   |

### Cutting the power after a cancel (build B)

A script started and cancelled firings in a loop. Contact was lost about 6 s
after the last acknowledged cancel (firing 37). After the boot there was no
recovery, and `last_firing` was 37, `cancelled`.

### Firing 1: resuming a hold (build B, heater connected)

| Time     | What                                                                    |
| -------- | ----------------------------------------------------------------------- |
| 11:21:40 | Started at 16 °C                                                        |
| 11:46:04 | Peak, 115.25 °C on the way to 100 °C                                    |
| 11:53:03 | Hold at 90 °C started                                                   |
| 11:58:42 | Last reading before the cut                                             |
| 12:01:54 | Back at about 75 °C, 599 s of hold left, eligible once the clock synced |
| 12:02:08 | Resumed at 80.25 °C, climbing at 100 °C/h                               |
| 12:08:01 | Target reached, hold restarted for 9 min 59 s                           |
| 12:18:00 | `completed`, climate `OFF`                                              |

- The resume dialog showed the 90 °C hold target, and Stop appeared as soon as
  the firing was resumed.
- The reading was 85.3–100.8 °C in the first part of the hold and 84–99.3 °C in
  the second.

### Reboot while cooling, and the trace (build B)

- All 57 firing samples were the same after the reboot. The outage is 11 `null`
  samples, longer than the cut because unsaved samples are lost with it.
- Cooling carried on at the right times: `[99, null, 90.8, 87]`. The `null` is a
  sample that hadn't been saved when the kiln rebooted.

<details>
<summary>Trace of firing 1, before the reboot</summary>

```json
{
	"id": 38,
	"schedule": {
		"name": "Live 1 resume",
		"steps": [[200, 100, 0], [100, 90, 15]]
	},
	"started_at": 1797938500,
	"start_temperature": 16,
	"interval_s": 60,
	"samples": [
		15.5,
		15.8,
		17,
		23.8,
		36.8,
		40.8,
		39,
		36.8,
		35.3,
		34.3,
		45.5,
		66.3,
		67.5,
		63.3,
		59,
		55,
		53.5,
		71.3,
		92.8,
		89.5,
		83,
		77.3,
		72.8,
		82.3,
		112.3,
		112.8,
		104.5,
		97,
		91.5,
		86.8,
		null,
		null,
		null,
		null,
		null,
		null,
		null,
		null,
		null,
		null,
		null,
		80.3,
		82.8,
		83.8,
		84.5,
		86,
		90.8,
		94.8,
		94.8,
		92.5,
		90.3,
		87.8,
		86.8,
		85,
		85.3,
		91.5,
		98.5
	],
	"cooling": { "started_after_s": 3381, "interval_s": 120, "samples": [99] },
	"more": false
}
```

</details>

### Firing 2: Stop after a resume (build B, heater connected)

A second start gave 409. After the cut and resume, Stop was sent at 12:28:58
with the climate `HEATING`. The climate was `OFF` within 0.5 s and the firing
`cancelled`. The reading was 90.5 °C at Stop, never went above 91 °C after it,
and was 87.3 °C three minutes later. Nobody reported watching the SSR's LED, so the
evidence that the heater went off is the climate and the falling reading.

### Ready to open (build B)

After firing 2 the kiln was left to cool from 90.5 °C, polled every 5 seconds.
`opening.phase` was `cooling` in every poll until 13:37:06, when it became
`ready` at 50 °C, the threshold. The last poll before that read 50.25 °C. It
stayed `ready` at 49.5–50 °C in 51 polls over the next minute. The climate was
`OFF` throughout, and the reading fell steadily.

### Requests, heap and flash

| Build A, idle, with a 630-sample trace | Body   | Build  | Send   |
| -------------------------------------- | ------ | ------ | ------ |
| `GET /kiln/firing?since=0`             | 2806 B | 2.0 ms | 3.7 ms |
| `GET /kiln/firing?since=480`           | 2020 B | 1.5 ms | 3.5 ms |

- Free heap was 241–243 KB during those requests, with a largest block of
  192–200 KB. The lowest free heap seen since a boot was 224,052 B, on build B.
- `Trace: loaded in` was 249.9 ms on build A with the glaze trace and 190.1 ms
  on build B.
- Trace flash operations averaged 3.83 ms on build A (61 operations, 7.93 ms at
  most). The slowest on build B was 33.96 ms.
- There were no "took a long time" warnings.

## Conclusion

Recovery works on the kiln: the heater stays off until someone resumes, a
resumed hold reheats at the step rate before it counts down, and the firing
completes. Stop works while heating, after a resume and while the trace is being
fetched.

Build A kept calling for heat after the thermocouple unit was unplugged. #133
fixes that, and the delay in heating after idling. Don't fire a build without it
unattended.

Control is loose at low temperature: up to 15 °C over a 100 °C target and about
10 °C either side of a 90 °C hold.

**Not covered:** a cancel during a fault shutdown, a power cut within a second of
a cancel, a checkpoint with no time, losing the sensor with the heater connected,
a broken thermocouple on a KMeter that still answers, a real stalled client during
a long firing, and the 40-step `/kiln/state` procedure.
