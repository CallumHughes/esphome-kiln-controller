# `/kiln/state` heap and latency during a firing

> Draft: the procedure is ready, the results aren't. Rename the file to the
> date of the run, fill in the results, and add it to the table in
> [`README.md`](README.md).

- **Date:** YYYY-MM-DD
- **Board:** M5Stack AtomS3 (ESP32-S3), the [example config](../../firmware/devices/example_kiln_api.yml)
- **Partition table:** default
- **ESPHome / ESP-IDF:** 2026.12.1 / 6.1.1
- **Firmware:** two local builds, both with `measure_state_requests: true`:
  - _before_: `92f318e` (before [#110](https://github.com/CallumHughes/esphome-kiln-controller/pull/110)) with the same instrumentation applied by hand, on branch `CallumHughes/measure-kiln-state-before-110`
  - _after_: `main` with the instrumentation, commit `…` (record the one flashed)
- **Verifies:** [#104](https://github.com/CallumHughes/esphome-kiln-controller/issues/104)

## Instrumentation

`measure_state_requests: true` under `kiln_api` defines
`KILN_API_MEASURE_STATE`. Without it, none of this is compiled in. With it,
`handle_state_request()` times every `GET /kiln/state`, and once a minute
logs a summary at DEBUG:

```
State: <n> requests in <s> s, body max <B> B, build avg <ms> max <ms> ms,
send avg <ms> max <ms> ms, free heap min <B> B in window, <B> B now,
<B> B lowest since boot, largest block <B> B
```

- **build**: waiting for `control_mutex_` plus `get_state()`. Before #110 this
  includes copying the body into a `std::string`.
- **send**: `beginResponse()` plus `send()`, which returns once
  `httpd_resp_send()` has written the body. Before #110 this includes the
  second copy, in `beginResponse()`. Send time depends on WiFi, so compare it
  between runs on the same network only.
- **free heap min in window**: free 8-bit heap with the body allocated: after
  `get_state()` in the after build, after `beginResponse()` (both copies) in
  the before build.
- **lowest since boot**: `heap_caps_get_minimum_free_size()`, which catches
  peaks that land between samples. Only a reboot resets it.

A window closes on the first request after 60 s, so an idle minute with no
clients logs nothing.

## Procedure

Supervise the kiln throughout: it heats to about 110 °C.

1. Build and flash the _after_ build. In the device YAML, point
   `external_components` at `ref: main`, or at `ref: CallumHughes/measure-kiln-state-before-110` for the before build, and set
   `measure_state_requests: true`. Read the logs with
   `esphome logs <config>`. Keep `kiln_api_0.2.2` at DEBUG.
2. Write the 40-step schedule. It ramps at 240 °C/h in 2 °C steps from 30 °C to
   108 °C with no holds, then holds 5 minutes: about 25 minutes from a cold
   kiln. Start at or below 30 °C.

   ```sh
   node -e 'const s=Array.from({length:40},(_,i)=>[240,30+2*i,i===39?5:0]);console.log(JSON.stringify({name:"Heap test 40 steps",schedule:s}))' > heap-test.json
   ```

3. **Idle, 1 client:** reboot, open Status in one browser tab, and leave it for
   3 summaries. Close every other tab that loads the UI, since the app polls
   on every page.
4. **Idle, 3 clients:** open Status in 3 tabs, or 3 devices, and keep each
   visible: hidden tabs stop polling. Wait for 3 summaries.
5. **Running, 1 and 3 clients:** start the schedule
   (`curl -X POST -H 'Content-Type: application/json' --data @heap-test.json http://<kiln>/kiln/schedule`).
   With 3 clients, wait for 3 summaries, then close 2 tabs and wait for 3 more.
6. **Interrupted, 1 and 3 clients:** during the ramp, cut the kiln's power and
   restore it. With the firing awaiting review, take 3 summaries with 1 client
   and 3 with 3 clients. Then discard it with Stop or
   `POST /kiln/schedule/cancel`. Don't resume it.
7. Note the lowest-since-boot figure at the end, then repeat steps 3–6 on the
   _before_ build.

## Results

Body size in bytes, times in ms (average / max over the summaries), heap in
bytes.

| Build  | State       | Clients | Requests/min | Body | Build | Send | Free with body (min) | Largest block |
| ------ | ----------- | ------- | ------------ | ---- | ----- | ---- | -------------------- | ------------- |
| after  | idle        | 1       |              |      |       |      |                      |               |
| after  | idle        | 3       |              |      |       |      |                      |               |
| after  | running     | 1       |              |      |       |      |                      |               |
| after  | running     | 3       |              |      |       |      |                      |               |
| after  | interrupted | 1       |              |      |       |      |                      |               |
| after  | interrupted | 3       |              |      |       |      |                      |               |
| before | idle        | 1       |              |      |       |      |                      |               |
| before | idle        | 3       |              |      |       |      |                      |               |
| before | running     | 1       |              |      |       |      |                      |               |
| before | running     | 3       |              |      |       |      |                      |               |
| before | interrupted | 1       |              |      |       |      |                      |               |
| before | interrupted | 3       |              |      |       |      |                      |               |

Lowest free heap since boot at the end of each build's run:

- after:
- before:

Raw log lines:

```
```

## Conclusion

What the figures say about the cost of a state poll, whether #110 changed it,
and whether it's worth leaving the schedule steps out of polls.
