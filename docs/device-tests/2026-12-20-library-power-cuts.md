# Power cuts during library saves

- **Date:** 2026-12-20
- **Board:** M5Stack AtomS3 (ESP32-S3), the [example config](../../firmware/devices/example_kiln_api.yml)
- **Partition table:** default
- **ESPHome / ESP-IDF:** 2026.12.1 / 6.1.1
- **Firmware:** `main` with the temporary debug logging from [#77](https://github.com/CallumHughes/esphome-kiln-controller/pull/77) (`19839c6`), as in the [storage measurements](2026-12-20-nvs-storage.md). The exact build commit wasn't recorded
- **Verifies:** [#37](https://github.com/CallumHughes/esphome-kiln-controller/issues/37): interrupted saves leave the library intact

## Procedure

A 40-step schedule was saved repeatedly, about 15 times a second, through
`POST /kiln/schedules/{id}` with the latest revision each time. Power was cut
three times mid-run. After each power-on the schedule was read back with
`GET /kiln/schedules/{id}` and compared with the last acknowledged revision.

## Results

| Cut | Loaded after power-on               | Steps  |
| --- | ----------------------------------- | ------ |
| 1   | revision 155, the last acknowledged | intact |
| 2   | revision 340, the save in flight    | intact |
| 3   | revision 680, the last acknowledged | intact |

One save's reply was dropped but the save had still committed. The library
recovered correctly to it (revision 500).

## Conclusion

Each time the library loaded at either the last acknowledged revision or the
save in flight, with its steps intact. A save can commit even though its reply
is lost, so a client that gets no answer must reload before retrying.

None of these cuts landed inside the 4–5 ms flash write itself. That case
rests on the host tests, which cover a write cut off partway, and on NVS being
designed to survive power loss.
