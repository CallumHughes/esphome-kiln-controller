# `target_temperature` after boot

- **Date:** 2026-12-20
- **Board:** M5Stack AtomS3 (ESP32-S3), the [example config](../../firmware/devices/example_kiln_api.yml)
- **Partition table:** default
- **ESPHome / ESP-IDF:** not recorded; probably 2026.12.1 / 6.1.1, as in the [storage measurements](2026-12-20-nvs-storage.md)
- **Firmware:** `main`. The exact build commit wasn't recorded
- **Verifies:** [#17](https://github.com/CallumHughes/esphome-kiln-controller/issues/17), via [#79](https://github.com/CallumHughes/esphome-kiln-controller/pull/79): decision 4 in [`packages/contract/AGENTS.md`](../../packages/contract/AGENTS.md), that `target_temperature` is never `null`

## Procedure

Power-cycle the kiln, then read the state before any schedule runs:

```sh
curl http://kiln.local/kiln/state
```

## Results

The response had `"target_temperature":0`, a number and not `null`.

## Conclusion

This confirms what reading ESPHome's PID climate code (2026.12.1) suggested: at
boot it either restores the saved setpoint through a `ClimateCall`, which drops
a NaN target, or uses `default_target_temperature`, which the config requires.
The contract keeps `target_temperature` non-nullable.
