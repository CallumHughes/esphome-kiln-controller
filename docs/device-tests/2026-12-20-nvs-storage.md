# NVS storage and save time

- **Date:** 2026-12-20
- **Board:** M5Stack AtomS3 (ESP32-S3), the [example config](../../firmware/devices/example_kiln_api.yml)
- **Partition table:** default (NVS `0x70000`, 448 KiB)
- **ESPHome / ESP-IDF:** 2026.12.1 / 6.1.1
- **Firmware:** `main` with the temporary debug logging from [#77](https://github.com/CallumHughes/esphome-kiln-controller/pull/77) (`19839c6`). The exact build commit wasn't recorded
- **Verifies:** [#37](https://github.com/CallumHughes/esphome-kiln-controller/issues/37): free NVS entries and save latency, to settle the library limits

## Procedure

#77 added logging to `firmware/components/kiln_api/library_nvs.cpp`:

- in `dump_config()` and after every write, `nvs_get_stats()` and the
  `kiln_library` namespace's `nvs_get_used_entry_count()`:
  `NVS: <used> of <total> entries used (<n> by the library), <free> free, <available> available`
- around `nvs_set_blob()` plus `nvs_commit()`, the elapsed `esp_timer_get_time()`:
  `Wrote record <name> (<bytes> bytes) in <ms> ms`

Schedules were saved from the UI and with `curl` while reading `esphome logs`.
The end-to-end save and read times were taken from the client.
[#78](https://github.com/CallumHughes/esphome-kiln-controller/pull/78) removed
the logging again. To measure again, for example on another board or partition
table, restore those lines (`git show 19839c6 -- firmware/components`). Two
warnings remain permanently: one when a save is refused for lack of NVS space,
with the entry counts, and one when a write fails.

## Results

| What              | Measured                                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| NVS partition     | `0x70000` (448 KiB) = 14,112 entries of 32 bytes                                                                                |
| In use at boot    | 234 entries (153 by the library, 2 schedules plus older copies and deletion markers), 13,752 available                          |
| One 8-step record | 74 bytes, 2 entries on first write, none extra when overwritten                                                                 |
| Write and commit  | 2.8–35 ms, median 4.7 ms over 680 writes of a 40-step record. About 1 in 100 takes around 30 ms, probably NVS page housekeeping |
| Save over WiFi    | 60–110 ms end to end, against 43–55 ms for a read                                                                               |

The first session's 11 writes (10 updates and a delete) took 2.8–4.3 ms,
median about 3.5 ms. The 680-write figures include the saves of the
[power-cut test](2026-12-20-library-power-cuts.md), which ran on the same
build.

## Conclusion

- **Space.** A record holds at most 319 bytes (40 steps), about 12 entries
  including headers. Two copies for each of 20 schedules is 40 records, about
  480 entries or 3.4% of the partition. More than 13,000 entries stay free
  after the 512-entry (16 KiB) reserve, so space is not what limits the
  library. The record size grows with the step count, and the record count
  grows with the schedule count.
- **Flash wear.** NVS spreads writes across its pages, and each save writes a
  few hundred bytes at most, so a kiln's save rate won't wear the flash out.
- **Save time.** The flash write is a small part of a save. The HTTP round
  trip dominates. The README's earlier estimate of about 35 ms per save was
  about 10× the typical write.
- **Other limits.** Request bodies must stay under 4096 bytes. Each step is
  about 18 bytes of JSON, so a body holds roughly 200 steps. A record stores
  6 bytes per step. The whole library is also kept in RAM, about 6 KB when
  full, against about 250 KB of free heap at boot. Raising either limit needs
  changes to the contract (`packages/contract`), the firmware and the
  simulator together.

These figures hold for this board and partition table. Measure again before
relying on them elsewhere.
