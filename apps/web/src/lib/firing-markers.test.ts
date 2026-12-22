import type { ScheduleStep } from "@esphome-kiln-controller/contract";
import { expect, test } from "vitest";
import {
	CONE_RATES,
	CONES,
	inversionsInRange,
	nearestCone,
} from "./firing-markers";
import { schedulePlot } from "./schedule-plot";

const cone = (steps: ScheduleStep[], start = 20) =>
	nearestCone(schedulePlot(steps, start).points);

/** Up to 100 °C below the peak at 200 °C/h, then the rest at `rate`. */
const climb = (peak: number, rate: number): ScheduleStep[] => [
	[200, peak - 100, 0],
	[rate, peak, 0],
];

const inversions = (steps: ScheduleStep[], start = 20) =>
	inversionsInRange(schedulePlot(steps, start).points).map(({ id }) => id);

test("gives a different cone for the same peak at each chart rate", () => {
	expect(cone(climb(1222, 15))).toEqual({
		cone: "9",
		temperature: 1224,
		columnRate: 15,
		peak: 1222,
		finalRate: expect.closeTo(15, 6),
		holdsAtPeak: false,
	});
	expect(cone(climb(1222, 60))).toMatchObject({
		cone: "6",
		temperature: 1222,
		columnRate: 60,
	});
	expect(cone(climb(1222, 150))).toMatchObject({
		cone: "5½",
		temperature: 1225,
		columnRate: 150,
	});
});

test("uses the slower column on a tie, whatever the start's rounding", () => {
	for (const start of [0.1, 20, 21.3, 33.37]) {
		// 50 °C at 50 °C/h and 50 °C at 30 °C/h take 2 h 40 min: 37.5 °C/h.
		const slowTie = cone(
			[
				[70, 1122, 0],
				[50, 1172, 0],
				[30, 1222, 0],
			],
			start
		);
		expect(slowTie?.finalRate).toBeCloseTo(37.5, 6);
		expect(slowTie?.columnRate).toBe(15);
		const fastTie = cone([[105, 1222, 0]], start);
		expect(fastTie?.finalRate).toBeCloseTo(105, 6);
		expect(fastTie?.columnRate).toBe(60);
	}
	expect(cone(climb(1222, 38))?.columnRate).toBe(60);
	expect(cone(climb(1222, 106))?.columnRate).toBe(150);
});

test("uses the cooler cone on a tie", () => {
	// Halfway between cone 7 (1239 °C) and cone 8 (1249 °C).
	expect(cone(climb(1244, 60))?.cone).toBe("7");
	expect(cone(climb(1245, 60))?.cone).toBe("8");
});

test("uses the hotter cone on a tie when the plan holds at its peak", () => {
	// A bisque halfway between cone 07 (987 °C) and cone 06 (1013 °C).
	const bisque = (hold: number): ScheduleStep[] => [
		[50, 100, 60],
		[80, 600, 0],
		[150, 1000, hold],
	];
	expect(cone(bisque(0))?.cone).toBe("07");
	expect(cone(bisque(10))?.cone).toBe("06");
	// Short of halfway, a hold changes nothing.
	expect(cone([[150, 999, 10]])?.cone).toBe("07");
});

test("counts pauses in the last 100 °C but not one where it starts", () => {
	const paused = cone([
		[150, 1172, 60],
		[150, 1222, 0],
	]);
	expect(paused?.finalRate).toBeCloseTo(60, 6);
	expect(paused?.cone).toBe("6");
	const before = cone([
		[150, 1122, 600],
		[150, 1222, 0],
	]);
	expect(before?.finalRate).toBeCloseTo(150, 6);
	expect(before?.cone).toBe("5½");
});

test("averages the last 100 °C over the ramps it spans", () => {
	// 50 °C at 150 °C/h and 50 °C at 30 °C/h take 2 h.
	const result = cone([
		[150, 1172, 0],
		[30, 1222, 0],
	]);
	expect(result?.finalRate).toBeCloseTo(50, 6);
	expect(result?.cone).toBe("6");
});

test("ignores cooling after the peak", () => {
	expect(cone([...climb(1222, 60), [300, 1000, 30], [50, 600, 0]])).toEqual(
		cone(climb(1222, 60))
	);
});

test("measures to the first arrival at the peak, from the last climb to it", () => {
	const again = cone([...climb(1222, 150), [300, 1000, 0], [15, 1222, 0]]);
	expect(again?.finalRate).toBeCloseTo(150, 6);
	const dipBefore = cone([
		[150, 1200, 0],
		[300, 1000, 0],
		[60, 1222, 0],
	]);
	expect(dipBefore?.finalRate).toBeCloseTo(60, 6);
	// A dip that stays in the last 100 °C is part of the climb: 78 °C up and
	// 50 °C down at 100 °C/h, then 72 °C up.
	const dipWithin = cone([
		[100, 1200, 0],
		[100, 1150, 0],
		[100, 1222, 0],
	]);
	expect(dipWithin?.finalRate).toBeCloseTo(50, 6);
});

test("needs a full 100 °C climb to the peak", () => {
	expect(cone([[60, 1222, 0]], 1123)).toBeNull();
	expect(cone([[60, 1222, 0]], 1122)?.cone).toBe("6");
	// Starting above every target, the kiln is hottest at the start.
	expect(cone(climb(1222, 60), 1250)).toBeNull();
	expect(cone([])).toBeNull();
	expect(nearestCone([])).toBeNull();
});

test.each([
	[15, 641, "019", 1300],
	[60, 571, "022", 1321],
	[150, 575, "022", 1341],
])("allows 15 °C outside the %i °C/h column", (rate, low, lowCone, high) => {
	expect(cone(climb(low - 1, rate))).toBeNull();
	expect(cone(climb(low, rate))?.cone).toBe(lowCone);
	expect(cone(climb(high, rate))?.cone).toBe("12");
	expect(cone(climb(high + 1, rate))).toBeNull();
});

test("gives a cone in the column's wide gaps, however far the nearest is", () => {
	// 25 °C from both cone 014 (757 °C) and cone 013 (807 °C).
	expect(cone(climb(782, 15))).toMatchObject({ cone: "014", temperature: 757 });
	expect(cone(climb(783, 15))).toMatchObject({ cone: "013", temperature: 807 });
	expect(cone(climb(696, 60))?.cone).toBe("019");
	expect(cone(climb(697, 60))?.cone).toBe("018");
	expect(cone(climb(714, 150))?.cone).toBe("019");
	expect(cone(climb(715, 150))?.cone).toBe("018");
});

test.each(CONE_RATES)(
	"gives a cone at every peak in the %i °C/h column",
	(rate) => {
		const column = CONES.flatMap((row) => row[rate] ?? []);
		for (
			let peak = Math.min(...column);
			peak <= Math.max(...column);
			peak += 1
		) {
			expect(cone(climb(peak, rate)), `${peak} °C`).not.toBeNull();
		}
	}
);

test("keeps cone 06 apart from cone 6", () => {
	expect(cone(climb(998, 60))?.cone).toBe("06");
	expect(cone(climb(1222, 60))?.cone).toBe("6");
	expect(new Set(CONES.map((row) => row.cone)).size).toBe(36);
});

test("reports a hold at the peak without counting it in the rate", () => {
	const held = cone([
		[200, 1122, 0],
		[60, 1222, 60],
	]);
	expect(held).toEqual({ ...cone(climb(1222, 60)), holdsAtPeak: true });
	// The hold can be a step of its own.
	expect(cone([...climb(1222, 60), [60, 1222, 10]])?.holdsAtPeak).toBe(true);
	// A hold elsewhere doesn't count.
	expect(cone([...climb(1222, 60), [60, 1200, 10]])?.holdsAtPeak).toBe(false);
});

test("gives only the inversions the plan's range includes", () => {
	expect(inversions([[100, 1000, 0]])).toEqual(["cristobalite", "quartz"]);
	expect(inversions([[100, 400, 0]])).toEqual(["cristobalite"]);
	expect(inversions([[100, 200, 0]])).toEqual([]);
	// Touched exactly, and missed by 1 °C, from below and above.
	expect(inversions([[100, 573, 0]])).toEqual(["cristobalite", "quartz"]);
	expect(inversions([[100, 572, 0]])).toEqual(["cristobalite"]);
	expect(inversions([[100, 220, 0]], 500)).toEqual(["cristobalite"]);
	expect(inversions([[100, 221, 0]], 500)).toEqual([]);
	// Crossed only while cooling.
	expect(inversions([[100, 500, 0]], 700)).toEqual(["quartz"]);
});

test("lists every column from the coolest cone to the hottest", () => {
	for (const rate of CONE_RATES) {
		const column = CONES.map((row) => row[rate]).filter(
			(temperature) => temperature !== null
		);
		expect(column).toHaveLength(rate === 15 ? 33 : 36);
		for (const [index, temperature] of column.entries()) {
			expect(temperature).toBeGreaterThan(column[index - 1] ?? 0);
		}
	}
});
