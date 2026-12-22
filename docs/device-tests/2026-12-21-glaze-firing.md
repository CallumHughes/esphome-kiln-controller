# Full glaze firing, its cooling and a reboot afterwards

- **Date:** 2026-12-21 to 2026-12-22 (times below are UTC)
- **Board:** M5Stack AtomS3 (ESP32-S3), KMeter-ISO, SSR
- **Partition table:** not recorded
- **ESPHome / ESP-IDF:** 2026.12.2 / not recorded. The repository still pins
  2026.12.1
- **Firmware:** `ref: main`, built 2026-12-21 16:55:27. The commit wasn't
  recorded, but it can only be `129c10a`
  ([#125](https://github.com/CallumHughes/esphome-kiln-controller/pull/125)):
  the device reports `steps_hash`, which that commit added, and the next commit
  on `main` came an hour after the build. `measure_state_requests` was off
- **Verifies:** parts of
  [#55](https://github.com/CallumHughes/esphome-kiln-controller/issues/55),
  [#69](https://github.com/CallumHughes/esphome-kiln-controller/issues/69),
  [#100](https://github.com/CallumHughes/esphome-kiln-controller/issues/100) and
  [#105](https://github.com/CallumHughes/esphome-kiln-controller/issues/105)

## Procedure

A normal, supervised firing, not a scripted test.

1. Start the saved "Glaze" schedule at 11 °C: 100 °C/h to 600 °C, 150 °C/h to
   1020 °C, 60 °C/h to 1080 °C and hold 15 min, then 9999 °C/h down to 1000 °C
   and hold 30 min.
2. Let it finish and cool. The kiln went offline at 09:35, at about 25 °C.
3. After the kiln was powered on again, read `GET /kiln/state`,
   `GET /kiln/firing?since=0` and `?since=480`, and the first events from
   `/events`, about a minute after boot.
4. Compare the trace with Home Assistant's 5-minute statistics for the
   temperature sensor, which are recorded independently of `kiln_api`.

## Results

### Firing

|                 | Expected                                            | Recorded                                         |
| --------------- | --------------------------------------------------- | ------------------------------------------------ |
| Start           |                                                     | 17:00:34 at 11 °C                                |
| End             | 10 h 26 min 53 s after the start, from the schedule | 03:29:36, after 10 h 29 min 2 s, `completed`     |
| Peak            | 1080 °C                                             | 1081.25 °C, the same as Home Assistant's maximum |
| Hold at 1080 °C | 15 min                                              | About 15 min, samples 1079–1080.5 °C             |
| Hold at 1000 °C | 30 min                                              | About 30 min, samples 999–1000.3 °C once settled |

Reading less the schedule's planned temperature, from the 60 s samples:

| Minutes | Planned      | Mean | Range          |
| ------- | ------------ | ---- | -------------- |
| 0–120   | 11–211 °C    | −0.6 | −13.5 to +14.1 |
| 120–220 | 211–378 °C   | −0.4 | −6.2 to +7.3   |
| 220–354 | 378–600 °C   | −0.7 | −3.2 to +2.8   |
| 354–522 | 600–1020 °C  | −0.9 | −3.2 to +1.5   |
| 522–582 | 1020–1080 °C | −0.4 | −1.1 to +0.2   |

- Below about 400 °C the reading swung around the ramp, most in the first two
  hours.
- After the drop from 1080 °C the kiln undershot the 1000 °C hold, to 973.5 °C
  in Home Assistant, and was back at 1000 °C within about 4 minutes. The hold
  was already counting.

### Cooling

- No cooling sample is higher than the one before it, from 1000 °C at the end
  to the last.
- The trace stopped at its first sample at or below 50 °C: 47.8 °C at 08:45:37.
- The kiln fell from 60 °C to 47.8 °C in 4 minutes, against about 1 °C per
  sample before that, because it was opened at about 08:42.

The estimate Status shows was not noted at the time. It was worked out
afterwards by running `coolingFinish()` from `apps/web` on the recorded samples
up to each point. The kiln reached 60 °C, before it was opened, at 08:41.

| Reading  | At    | Estimate for 60 °C | Estimate for 50 °C |
| -------- | ----- | ------------------ | ------------------ |
| 780 °C   | 03:41 | 06:00              | 06:15              |
| 591.5 °C | 04:05 | 08:00              | 08:15              |
| 397 °C   | 04:45 | 08:15              | 08:45              |
| 295.8 °C | 05:17 | 08:30              | 09:00              |
| 197 °C   | 06:05 | 08:45              | 09:15              |
| 98.8 °C  | 07:33 | 08:45              | 09:15              |
| 62 °C    | 08:37 | 08:45              | 09:15              |

### After the reboot

- Reset reason `power-on event`, climate `OFF` with target 0, `recovery` null.
- `last_firing` was back with the schedule, start, end, peak and outcome.
- `opening.phase` was `ready` at 21.5 °C, with a 50 °C threshold.
- The trace was whole: 630 firing and 159 cooling samples, none `null`.

<details>
<summary>State and trace as read (the two trace pages joined)</summary>

```json
{
	"id": 0,
	"step": 0,
	"running": false,
	"started_at": 0,
	"start_temperature": 0,
	"temperature": 21.5,
	"target_temperature": 0,
	"schedule": { "name": "", "steps_hash": 0 },
	"last_firing": {
		"id": 3,
		"schedule": { "name": "Glaze", "steps_hash": 361631083 },
		"started_at": 1797872434,
		"start_temperature": 11,
		"ended_at": 1797910176,
		"peak_temperature": 1081.25,
		"outcome": "completed"
	},
	"opening": {
		"phase": "ready",
		"ready_temperature": 50,
		"valid_for_ms": 29460
	},
	"recovery": null
}
```

```json
{
	"id": 3,
	"schedule": {
		"name": "Glaze",
		"steps": [[100, 600, 0], [150, 1020, 0], [60, 1080, 15], [9999, 1000, 30]]
	},
	"started_at": 1797872434,
	"start_temperature": 11,
	"interval_s": 60,
	"samples": [
		10.8, 11, 11, 11, 11.5, 11.3, 11.5, 14.3, 28.3, 38.3, 37.3, 34.5, 32.5,
		30.5, 29.3, 28, 27.3, 29.3, 44.8, 56.8, 54.8, 51, 48.3, 45.5, 43.8, 42, 42,
		54.3, 70.8, 70.5, 66.3, 62.5, 59.3, 57, 54.8, 61.5, 82.5, 85.8, 81.5, 76.8,
		72.8, 70, 67.5, 76, 96.5, 96.5, 91.3, 86.5, 82.5, 80, 90.3, 107.3, 105.3,
		99.8, 95, 91.8, 100.8, 116, 115.5, 110.3, 104.8, 102, 112.5, 125.8, 123.8,
		118, 113, 113, 129, 134, 129.3, 123.5, 121.8, 135, 144, 139.5, 133.5, 129,
		136, 152.8, 151.5, 145, 139.5, 140.8, 156.3, 161, 155, 149.3, 149.3, 163,
		169.3, 164, 157.8, 157.5, 172.5, 176.5, 170.3, 164.5, 169.3, 184, 182.3,
		175, 172.5, 184.5, 192, 186.3, 180, 184.3, 198.5, 196.8, 189.5, 187.5,
		201.8, 206, 199.3, 194.5, 204.8, 213.8, 207.3, 201, 208.5, 220, 215.3,
		209.8, 215, 224.3, 222.5, 218, 222, 230.3, 228, 224, 230.8, 236.8, 233.8,
		231.5, 237.8, 244, 238.5, 237.3, 246, 251, 244.5, 244.3, 254.5, 255.8,
		249.3, 253.3, 262.8, 260.8, 255.3, 261.8, 269.3, 264.5, 262.3, 271, 274.5,
		269.8, 271.5, 278.8, 278, 276, 280, 285.3, 282, 284, 289.5, 290, 288.8, 291,
		296.3, 295.8, 294.8, 298.3, 304, 302, 299.5, 308.3, 310, 306, 309.3, 315.8,
		313, 312.3, 321, 320, 316.8, 321.8, 326.8, 325.5, 324.8, 329.3, 333.3,
		330.8, 331.8, 338.3, 337.8, 336.8, 339.8, 345.3, 344, 342, 347.3, 351.5,
		348.3, 352.5, 355.5, 354.3, 356.3, 361.5, 360.5, 360.3, 362.3, 369, 367.5,
		365.5, 372, 373.8, 372.3, 374.8, 378.8, 378.5, 379.8, 381.8, 384, 385.8,
		387.3, 388.8, 390.3, 392, 393.8, 395.3, 396.8, 398.3, 400, 402, 403.8,
		405.8, 407.5, 409, 410.8, 412, 413.5, 415, 416.5, 418.3, 420.3, 422, 423.8,
		425.8, 427.3, 429, 430.8, 432.3, 434, 435, 436.5, 438.5, 440.3, 442, 443.3,
		445, 446.5, 448.3, 450.8, 452, 453.5, 455.3, 457, 458.5, 460, 461.8, 463.5,
		465, 468, 468.5, 469.8, 473, 473.3, 475, 476.8, 478.5, 480.5, 482.5, 484.5,
		485.3, 486.5, 488.3, 491, 491.5, 494.8, 494, 497.8, 499.8, 499.8, 501.3,
		504.8, 505, 506.5, 509, 509.8, 511.5, 512.8, 516.5, 517.8, 517.3, 521.3,
		521.5, 524.5, 525.5, 526, 529.8, 529, 532, 534.5, 534.8, 536.8, 539.3,
		539.5, 543.3, 543.3, 545.3, 547, 548, 550.3, 551.8, 553.8, 555.3, 556.5,
		558.3, 559.8, 562.5, 564.3, 565.5, 567.3, 567.5, 569, 574.5, 573.5, 573,
		580.5, 578.3, 577.8, 584.8, 582.5, 586, 587.8, 588.3, 591, 591.5, 592.8,
		594.8, 596, 599.3, 601, 602, 606, 607.5, 610.3, 615, 613.8, 618, 621, 623.8,
		625.8, 627.8, 630.8, 633.3, 635, 638.3, 640.3, 642.8, 645.3, 647.8, 651.3,
		653.5, 655.8, 658.5, 660.5, 664.3, 665, 667.5, 670, 672.5, 675, 677.5,
		680.3, 682.8, 685.3, 688, 689.3, 693.8, 696, 697.8, 700.5, 702.8, 705, 708,
		709.3, 715, 713.3, 719.8, 722, 724.8, 725.3, 728, 731, 733.3, 733.3, 739.8,
		741, 743, 745.8, 748.5, 751, 753.5, 755.8, 756.8, 762.3, 764, 765.8, 766,
		769.8, 774, 775.8, 778.8, 780.5, 783, 785.3, 788.5, 790.8, 792.8, 795, 798,
		801, 803.3, 805.8, 808.3, 811, 812.5, 814, 820, 820.5, 822.8, 825.5, 828,
		830.3, 832.8, 835.3, 837.8, 840, 843.5, 845.3, 848.3, 850.5, 852.5, 855.3,
		857.8, 860.3, 863, 865.5, 868, 870.3, 872.5, 875.3, 878, 881.5, 881.8,
		886.5, 888.8, 890.8, 892.8, 895.3, 898, 901.5, 902.5, 905, 909, 911, 912.8,
		916, 918, 921.3, 923.5, 925.8, 928, 930.3, 932.8, 935.8, 938, 940.5, 942.3,
		946.3, 948, 951, 953.8, 957, 958.5, 961.5, 961.5, 968, 968, 971, 973.3,
		975.3, 978.5, 981.3, 983.8, 985, 988.3, 990.5, 992.5, 995.8, 998.5, 1000.8,
		1003.3, 1005.5, 1008, 1010, 1013.8, 1016, 1018, 1020.8, 1021.3, 1022,
		1023.5, 1023.8, 1025.5, 1026.8, 1027.8, 1028.5, 1029.3, 1030.5, 1031.5,
		1032, 1033.3, 1034, 1035.5, 1036.5, 1037.3, 1038.8, 1039.8, 1040.3, 1041.3,
		1042, 1043.3, 1044, 1044.8, 1045.8, 1047.3, 1048, 1048.8, 1049.8, 1051.3,
		1051.8, 1053, 1054.5, 1055.3, 1056.5, 1057.5, 1058.5, 1059.5, 1060.3, 1061,
		1062, 1063, 1064, 1064.8, 1065.5, 1066.8, 1068.3, 1069.3, 1070.3, 1071.3,
		1072, 1073.3, 1074.3, 1075, 1076.3, 1077, 1077.8, 1078.8, 1079.8, 1080.5,
		1080.5, 1079, 1080.3, 1079.5, 1079.5, 1080.3, 1079.8, 1080.5, 1079.5,
		1080.5, 1080.5, 1079.8, 1080, 1080.5, 1038.3, 1001.3, 976, 986.5, 997.8,
		1000, 1000.3, 999.8, 1000, 999.8, 999, 999.8, 1000, 999, 999, 999.3, 999.3,
		999.5, 999.3, 999.3, 999.5, 999.3, 999.8, 999.5, 999.5, 999.5, 999.5, 1000,
		999.5, 999.8, 999.3, 1000
	],
	"cooling": {
		"started_after_s": 37743,
		"interval_s": 120,
		"samples": [
			1000, 925.3, 883.8, 852.3, 825.5, 801.8, 780, 760, 741.5, 723.3, 706.3,
			689.8, 674.3, 659.5, 644.8, 630.8, 617.5, 604.3, 591.5, 579.3, 567.5,
			555.8, 544.8, 533.8, 522.8, 512.5, 502.3, 492.3, 482.3, 472.8, 463.8,
			454.8, 445.8, 437.3, 428.8, 420.5, 412.5, 404.8, 397, 389.8, 382.5, 375.3,
			368.3, 361.5, 354.8, 348, 342, 335.5, 329.5, 323.8, 317.8, 312, 306.5,
			301, 295.8, 290.5, 285.5, 280.5, 275.5, 270.8, 266.3, 261.5, 257.3, 252.8,
			248.5, 244.3, 240, 236.3, 232.3, 228.5, 224.8, 221, 217.5, 213.8, 210,
			206.8, 203.5, 200.3, 197, 193.8, 190.8, 187.8, 184.5, 181.8, 178.8, 176,
			173.3, 170.5, 168, 165.3, 162.8, 160, 157.5, 155, 152.5, 150.3, 147.8,
			145.5, 143.3, 141, 138.8, 137, 134.5, 132.3, 130.5, 128.3, 126, 124.5,
			122.5, 120.5, 119, 117, 115.3, 113.5, 111.5, 109.8, 108, 106.3, 105,
			103.5, 101.8, 100.3, 98.8, 97.3, 95.5, 94.3, 92.8, 91.3, 90.3, 89, 87.5,
			86.3, 85, 83.8, 82.5, 81.3, 79.8, 78.8, 77.8, 76.5, 75.5, 74.3, 73.3,
			72.5, 71.3, 70.5, 69, 68.3, 67.3, 66.5, 65.5, 64.5, 63.5, 63, 62, 61, 60,
			56, 47.8
		]
	},
	"more": false
}
```

</details>

## Conclusion

The kiln ran a whole schedule on current firmware: each ramp reached its target,
each hold ran at the step target for its full time, and the firing ended as
`completed`. The summary and trace match Home Assistant and survive a power
cycle. The steady fall during cooling is consistent with the heater staying off,
though no log of the climate or SSR was kept.

The cooling estimate was within 5 minutes for 60 °C from about 200 °C down. It
was about 40 minutes early at 600 °C, and hours early in the first minutes. The
50 °C estimate can't be judged, because the kiln was opened first.

**Not covered:** Stop, a refused second start, a power cut or resume mid-firing,
a reboot during cooling, "Ready to open" appearing as the threshold was crossed,
losing the sensor, and heap, latency or flash timings.
