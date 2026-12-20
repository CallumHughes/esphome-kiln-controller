# Schedule library on the device

- **Date:** 2026-12-20 (persistence after reboot was checked from 2026-12-19)
- **Board:** M5Stack AtomS3 (ESP32-S3), the [example config](../../firmware/devices/example_kiln_api.yml)
- **Partition table:** default
- **ESPHome / ESP-IDF:** not recorded; probably 2026.12.1 / 6.1.1, as in the [storage measurements](2026-12-20-nvs-storage.md)
- **Firmware:** `main` after [#56](https://github.com/CallumHughes/esphome-kiln-controller/pull/56) (`d0b6912`). The exact build commit wasn't recorded
- **Verifies:** [#37](https://github.com/CallumHughes/esphome-kiln-controller/issues/37): the library's device checks

The storage, save-time and power-cut checks from the same issue have their own
logs: [NVS storage and save time](2026-12-20-nvs-storage.md) and
[power cuts during library saves](2026-12-20-library-power-cuts.md).

## Results

- **Persistence.** Saved schedules survived a power cycle.
- **Full library.** Filled to the limit (20 schedules). Further saves were
  refused as expected.
- **During a firing.** A supervised short test firing: library reads worked
  and library writes were refused throughout.
- **Stale revision, two browsers.** Saving over a schedule changed in another
  browser showed the conflict, kept the edits on screen and didn't overwrite
  the newer version.
- **Stale revision, API.** After a schedule moved to revision 2, an update and
  a delete sent with revision 1 each returned
  `409 {"reason":"schedule revision has changed"}`. Reading it back showed
  revision 2 unchanged. The test schedule was then deleted.

## Conclusion

The library behaves on the device as the host tests and simulator expect.
The firing here checked the library, not the control loop, and its firmware
commit wasn't recorded, so it doesn't count as the pre-release firing listed
in the [index](README.md#owed-before-the-next-release).
