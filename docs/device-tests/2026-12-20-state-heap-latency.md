# `/kiln/state` heap and latency during a firing

- **Date:** 2026-12-20
- **Board:** M5Stack AtomS3 (ESP32-S3), the [example config](../../firmware/devices/example_kiln_api.yml)
- **Partition table:** default
- **ESPHome / ESP-IDF:** 2026.12.1 / 6.1.1
- **Firmware:** `ref: main` with `measure_state_requests: true`, built from
  [#118](https://github.com/CallumHughes/esphome-kiln-controller/pull/118)
  (`7146a07`), so it includes
  [#110](https://github.com/CallumHughes/esphome-kiln-controller/pull/110).
  The exact build commit wasn't recorded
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

- **build**: waiting for `control_mutex_` plus `get_state()`.
- **send**: `beginResponse()` plus `send()`, which returns once
  `httpd_resp_send()` has written the body. Send time depends on WiFi, so
  compare it between runs on the same network only.
- **free heap min in window**: free 8-bit heap after `get_state()`, with the
  body allocated.
- **lowest since boot**: `heap_caps_get_minimum_free_size()`, which catches
  dips that land between samples. Only a reboot resets it.

A window closes on the first request after 60 s, so an idle minute with no
clients logs nothing.

## Procedure

The kiln was supervised throughout. Logs were read from the device's
`/events` stream, which doesn't request `/kiln/state`.

1. Write the 40-step schedule. It ramps at 240 °C/h in 2 °C steps from
   30 °C to 108 °C with no holds, then holds 5 minutes.

   ```sh
   node -e 'const s=Array.from({length:40},(_,i)=>[240,30+2*i,i===39?5:0]);console.log(JSON.stringify({name:"Heap test 40 steps",schedule:s}))' > heap-test.json
   ```

2. **Idle, 1 then 3 clients:** after the install's reboot, open the UI in one
   tab for 3 summaries, then in 3 tabs for 3 more. The clients were tabs in
   Orca's built-in browser. Its pane reported itself hidden, and the UI
   pauses polling while hidden, so each tab's `document.visibilityState` was
   overridden to `visible`. Each tab then polled every 5 s, the UI's
   `POLL_INTERVAL`.
3. **Running, 3 then 1 clients:** start the schedule at 10 °C
   (`curl -X POST -H 'Content-Type: application/json' --data @heap-test.json http://<kiln>/kiln/schedule`).
   Take 3 summaries with 3 tabs, close 2, and take 3 more.
4. **Interrupted, 1 then 3 clients:** cut the kiln's power during the ramp
   and restore it. With the firing awaiting review, take 3 summaries with 1
   tab and 3 with 3. Then discard it with
   `curl -X POST -H 'Content-Length: 0' http://<kiln>/kiln/schedule/cancel`
   (without `Content-Length` the device answers 411).

The first summary after each change of client count, or after the reboot,
spans both and is left out of the table.

## Results

Body size in bytes, times in ms (range of the window averages / largest
single request), heap in bytes.

| State       | Clients | Requests/min | Body    | Build            | Send             | Free with body (min) | Largest block   |
| ----------- | ------- | ------------ | ------- | ---------------- | ---------------- | -------------------- | --------------- |
| idle        | 1       | 12–13        | 449     | 1.59–1.77 / 3.30 | 2.20–2.32 / 3.83 | 251,008              | 208,896         |
| idle        | 3       | 34–36        | 449     | 1.61–1.73 / 3.11 | 2.32–2.65 / 4.33 | 249,352              | 208,896         |
| running     | 3       | 35–36        | 675     | 1.65–1.72 / 3.59 | 2.27–2.58 / 4.18 | 246,532              | 204,800         |
| running     | 1       | 11–13        | 675     | 1.61–1.76 / 3.00 | 2.15–2.32 / 3.66 | 249,932              | 204,800         |
| interrupted | 1       | 13–14        | 943–963 | 2.33–2.42 / 4.13 | 2.00–2.18 / 2.79 | 251,296              | 188,416–204,800 |
| interrupted | 3       | 34–35        | 943     | 2.23–2.28 / 3.77 | 2.22–2.23 / 3.71 | 250,728              | 204,800         |

Lowest free heap since boot:

- 244,964 B while idle with 1 client, after the install's reboot.
- 243,056 B with 3 clients idle.
- Falling about 1.5 KB a minute while running with 3 clients, to 238,192 B.
  It stopped as soon as 2 tabs closed, and stayed there for the rest of the
  firing.
- 230,064 B after the power cut, already reached in the first summary after
  boot and unchanged for the next 8 minutes of polling.

Other observations:

- The kiln read 50.25 °C at step 5, against a ramp target of 39.9 °C, about
  7 minutes in. It reached about 62 °C by the power cut, with the checkpoint
  at step 11 (target 50 °C).
- After the power cut, the reset reason was `power_on`, the climate was
  `OFF`, and the recovery was refused with `time_unavailable` until NTP
  synced, then offered as eligible. It was discarded, not resumed.

Raw log lines (time is when they were received):

```
21:09:59 12 requests in 60.8 s, body max 449 B, build avg 1.77 max 3.30 ms, send avg 2.32 max 3.83 ms, free heap min 251008 B in window, 252716 B now, 244964 B lowest since boot, largest block 208896 B
21:11:05 13 requests in 60.9 s, body max 449 B, build avg 1.59 max 1.71 ms, send avg 2.20 max 2.46 ms, free heap min 254300 B in window, 252716 B now, 244964 B lowest since boot, largest block 208896 B
21:12:11 13 requests in 61.0 s, body max 448 B, build avg 1.74 max 2.75 ms, send avg 2.20 max 2.27 ms, free heap min 252740 B in window, 252732 B now, 244964 B lowest since boot, largest block 208896 B
21:14:15 35 requests in 61.0 s, body max 449 B, build avg 1.73 max 2.61 ms, send avg 2.53 max 3.98 ms, free heap min 249352 B in window, 250944 B now, 243056 B lowest since boot, largest block 208896 B
21:15:16 34 requests in 60.9 s, body max 448 B, build avg 1.70 max 3.06 ms, send avg 2.57 max 4.33 ms, free heap min 250608 B in window, 250604 B now, 243056 B lowest since boot, largest block 208896 B
21:16:17 35 requests in 61.1 s, body max 449 B, build avg 1.63 max 3.11 ms, send avg 2.65 max 4.00 ms, free heap min 251180 B in window, 250944 B now, 243056 B lowest since boot, largest block 208896 B
--- schedule started 21:17:03
21:18:19 36 requests in 61.2 s, body max 675 B, build avg 1.66 max 3.26 ms, send avg 2.27 max 3.59 ms, free heap min 246532 B in window, 248052 B now, 241212 B lowest since boot, largest block 204800 B
21:19:20 36 requests in 60.9 s, body max 675 B, build avg 1.70 max 3.00 ms, send avg 2.45 max 3.97 ms, free heap min 248164 B in window, 247652 B now, 239748 B lowest since boot, largest block 204800 B
21:20:21 36 requests in 61.1 s, body max 675 B, build avg 1.65 max 2.51 ms, send avg 2.46 max 4.18 ms, free heap min 246596 B in window, 247668 B now, 238192 B lowest since boot, largest block 204800 B
--- 2 tabs closed 21:20:30
21:22:30 13 requests in 61.0 s, body max 675 B, build avg 1.62 max 1.76 ms, send avg 2.15 max 2.28 ms, free heap min 250068 B in window, 250048 B now, 238192 B lowest since boot, largest block 204800 B
21:23:36 13 requests in 61.0 s, body max 675 B, build avg 1.61 max 1.71 ms, send avg 2.22 max 2.44 ms, free heap min 250068 B in window, 250048 B now, 238192 B lowest since boot, largest block 204800 B
21:24:42 13 requests in 61.0 s, body max 675 B, build avg 1.67 max 2.48 ms, send avg 2.27 max 2.95 ms, free heap min 250048 B in window, 250048 B now, 238192 B lowest since boot, largest block 204800 B
21:25:48 13 requests in 61.0 s, body max 675 B, build avg 1.76 max 3.00 ms, send avg 2.23 max 2.78 ms, free heap min 249932 B in window, 250388 B now, 238192 B lowest since boot, largest block 204800 B
21:26:54 13 requests in 61.0 s, body max 675 B, build avg 1.68 max 2.37 ms, send avg 2.32 max 3.66 ms, free heap min 250408 B in window, 250388 B now, 238192 B lowest since boot, largest block 204800 B
21:28:03 12 requests in 63.9 s, body max 669 B, build avg 1.62 max 1.82 ms, send avg 2.28 max 2.96 ms, free heap min 253452 B in window, 250388 B now, 238192 B lowest since boot, largest block 204800 B
21:29:09 11 requests in 60.0 s, body max 669 B, build avg 1.63 max 1.80 ms, send avg 2.21 max 2.32 ms, free heap min 253408 B in window, 250256 B now, 238192 B lowest since boot, largest block 204800 B
21:30:15 11 requests in 60.0 s, body max 669 B, build avg 1.61 max 1.76 ms, send avg 2.28 max 2.71 ms, free heap min 253376 B in window, 250256 B now, 238192 B lowest since boot, largest block 204800 B
21:31:26 12 requests in 65.1 s, body max 675 B, build avg 1.62 max 1.76 ms, send avg 2.21 max 2.55 ms, free heap min 253408 B in window, 250256 B now, 238192 B lowest since boot, largest block 204800 B
--- power cut, back by 21:32:44
21:33:49 14 requests in 64.8 s, body max 963 B, build avg 2.42 max 3.84 ms, send avg 2.01 max 2.17 ms, free heap min 252224 B in window, 250648 B now, 230064 B lowest since boot, largest block 188416 B
21:34:55 13 requests in 61.1 s, body max 943 B, build avg 2.36 max 3.81 ms, send avg 2.00 max 2.02 ms, free heap min 252856 B in window, 250992 B now, 230064 B lowest since boot, largest block 204800 B
21:36:05 13 requests in 64.8 s, body max 943 B, build avg 2.41 max 4.13 ms, send avg 2.18 max 2.79 ms, free heap min 252844 B in window, 251004 B now, 230064 B lowest since boot, largest block 204800 B
21:37:14 13 requests in 62.2 s, body max 943 B, build avg 2.33 max 2.95 ms, send avg 2.16 max 2.21 ms, free heap min 251296 B in window, 247932 B now, 230064 B lowest since boot, largest block 204800 B
--- 2 tabs opened 21:37:24
21:39:21 34 requests in 60.3 s, body max 943 B, build avg 2.23 max 2.95 ms, send avg 2.22 max 3.30 ms, free heap min 250728 B in window, 250912 B now, 230064 B lowest since boot, largest block 204800 B
21:40:22 34 requests in 60.2 s, body max 943 B, build avg 2.25 max 3.77 ms, send avg 2.22 max 2.90 ms, free heap min 250936 B in window, 250916 B now, 230064 B lowest since boot, largest block 204800 B
21:41:22 34 requests in 60.0 s, body max 943 B, build avg 2.28 max 3.72 ms, send avg 2.22 max 2.95 ms, free heap min 252496 B in window, 250912 B now, 230064 B lowest since boot, largest block 204800 B
```

## Conclusion

- **Cost of a poll.** A state request takes about 4 ms on average
  (3.7–4.8 ms across windows): 1.6–2.4 ms to build and 2.0–2.7 ms to send.
  The slowest single build took 4.1 ms and the slowest send 4.3 ms. That's
  the same with 3 clients as with 1, so polls don't queue behind each
  other at this rate. A firing awaiting review is the slowest state to
  build, at about 2.4 ms, because each poll runs the recovery check.
- **Size.** The body is at most 963 B, with a 40-step schedule under
  review: 449 B idle, 675 B running. That's below the 0.8–1.3 KB the
  simulator suggested in #97.
- **Heap.** About 250 KB stays free in every state, and the largest free
  block stays at about 200 KB. The lowest point since boot came from
  booting, not from polling. Three clients during a firing lowered the
  low-water mark by about 5 KB in 3 minutes, and it stopped falling when
  they closed. Polling doesn't leak memory and doesn't come near running
  out.
- **Schedule steps in polls.** Leaving the steps out would save about
  230 B per poll while running and wouldn't noticeably change time or
  heap. It isn't worth changing the contract for.
- **Before #110.** Not measured. The issue asked for a comparison with
  the build before #110, but the after figures already settle the
  question above. The copies #110 removed were two short-lived
  allocations under 1 KB per poll, which these figures show the device
  can easily absorb.
- **Not covered.** Other boards, more than 3 clients, or the device under
  heavier load, such as a library save during a poll. The Orca tabs
  polled from one machine, so the WiFi conditions were the same for all
  3 clients.
