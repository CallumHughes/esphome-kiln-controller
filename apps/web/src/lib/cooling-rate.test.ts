import { describe, expect, it, test } from "vitest";
import recorded from "../../../../packages/contract/fixtures/firing/cooling.json";
import {
	coolingFinish,
	coolingRate,
	coolingTime,
	describeCoolingRate,
	roundUp,
} from "./cooling-rate";

/** Cooling samples 2 min apart, as the kiln records them. */
const cooling = (samples: (number | null)[]) => ({
	started_after_s: 545,
	interval_s: 120,
	samples,
});

/** `count` samples falling by `rate` °C/h from `from`. */
const falling = (rate: number, count: number, from = 800) =>
	Array.from({ length: count }, (_, index) => from - (index * rate) / 30);

describe("coolingRate", () => {
	it.each([
		["falling", 90, 8],
		["falling, with the fewest samples", 90, 5],
		["flat", 0, 8],
		["rising", -60, 8],
	])("gives the slope of a temperature that is %s", (_, rate, count) => {
		expect(coolingRate(cooling(falling(rate, count)))).toBe(rate);
	});

	it("smooths noise that would hide the slope between two samples", () => {
		const noise = [0.5, -0.5, 0.4, -0.6, 0.6, -0.4, 0.5, -0.5];
		const samples = falling(30, 8).map(
			(sample, index) => sample + (noise[index] ?? 0)
		);
		// The last two samples alone would say 60 °C/h.
		const rate = coolingRate(cooling(samples)) ?? 0;
		expect(Math.abs(rate - 30)).toBeLessThanOrEqual(3);
	});

	it("doesn't round the slope", () => {
		expect(coolingRate(cooling([100, 99.8, 99.7, 99.4, 99.4]))).toBe(4.8);
	});

	it("only counts the newest 8 samples", () => {
		const samples = [...falling(600, 20, 1200), ...falling(90, 8)];
		expect(coolingRate(cooling(samples))).toBe(90);
	});

	it("starts again after a missing sample", () => {
		const early = falling(300, 6, 1000);
		expect(
			coolingRate(cooling([...early, null, ...falling(90, 4)]))
		).toBeUndefined();
		// Inside the window of 8, but only the samples after it count.
		expect(coolingRate(cooling([...early, null, ...falling(90, 5)]))).toBe(90);
	});

	it.each([
		["no cooling", null],
		["no samples", cooling([])],
		["too few samples", cooling(falling(90, 4))],
		["a missing newest sample", cooling([...falling(90, 8), null])],
		["the fixture's gap", recorded.cooling],
	])("is unavailable with %s", (_, samples) => {
		expect(coolingRate(samples)).toBeUndefined();
	});
});

test.each([
	[85, "Cooling at 85 °C/h"],
	[5, "Cooling at 5 °C/h"],
	[5.4, "Cooling at 5 °C/h"],
	[4.8, "Temperature steady"],
	[0, "Temperature steady"],
	[-4.8, "Temperature steady"],
	[-5, "Temperature rising"],
	[undefined, "Cooling rate unavailable"],
])("describes %s °C/h", (rate, text) => {
	expect(describeCoolingRate(rate)).toBe(text);
});

test("shows a slope just under the limit as steady, and one at it as cooling", () => {
	const under = coolingRate(cooling([100, 99.8, 99.7, 99.4, 99.4]));
	expect(describeCoolingRate(under)).toBe("Temperature steady");
	// 5 °C/h exactly, which floating point makes 4.99999999999998.
	const at = coolingRate(
		cooling([61.3, 61, 60.8, 60.6, 60.5, 60.3, 60.2, 60.1])
	);
	expect(describeCoolingRate(at)).toBe("Cooling at 5 °C/h");
});

/**
 * `count` samples of a kiln losing heat in proportion to how far it is above
 * the room, the newest at `now`, with `tau` hours to lose 63% of that.
 */
const newton = (now: number, { count = 30, room = 20, tau = 10 } = {}) =>
	Array.from(
		{ length: count },
		(_, index) => room + (now - room) * Math.exp((count - 1 - index) / 30 / tau)
	);

/** The true seconds from `now` until that kiln is at `threshold`. */
const actual = (now: number, { room = 20, tau = 10, threshold = 50 } = {}) =>
	tau * 3600 * Math.log((now - room) / (threshold - room));

const target = { startTemperature: 20, threshold: 50 };

describe("coolingTime", () => {
	it.each([1000, 600, 300, 100])(
		"matches a kiln that cools by Newton's law from %s °C",
		(now) => {
			const ratio =
				(coolingTime(cooling(newton(now)), target) ?? 0) / actual(now);
			expect(ratio).toBeCloseTo(1, 3);
		}
	);

	it("takes the room as 25 °C after a warm start", () => {
		const samples = cooling(newton(300, { room: 25 }));
		const warm = { startTemperature: 180, threshold: 50 };
		const ratio = (coolingTime(samples, warm) ?? 0) / actual(300, { room: 25 });
		expect(ratio).toBeCloseTo(1, 3);
	});

	it("uses the last hour when the last 14 minutes are slower than 5 °C/h", () => {
		// 4 °C/h at 60 °C.
		const samples = newton(60);
		expect(coolingRate(cooling(samples))).toBeLessThan(5);
		const noise = [0.2, -0.2, 0.1, -0.1];
		const noisy = samples.map(
			(sample, index) => sample + (noise[index % 4] ?? 0)
		);
		const ratio = (coolingTime(cooling(noisy), target) ?? 0) / actual(60);
		expect(Math.abs(ratio - 1)).toBeLessThan(0.05);
	});

	it.each([
		["flat", falling(0, 8, 65.6), 0],
		["slightly rising", falling(-3, 8, 65), -3],
	])(
		"uses the last hour when the last 14 minutes are %s",
		(_, newest, rate) => {
			// 22 samples falling by 0.2 °C each, then the newest 8.
			const samples = cooling([...falling(6, 22, 70), ...newest]);
			expect(coolingRate(samples)).toBe(rate);
			expect(coolingTime(samples, target)).toBeGreaterThan(0);
		}
	);

	it("needs 15 samples in a row to use the last hour", () => {
		const slow = falling(3, 15, 70);
		expect(coolingTime(cooling(slow), target)).toBeGreaterThan(0);
		expect(coolingTime(cooling(slow.slice(1)), target)).toBeUndefined();
		expect(
			coolingTime(cooling([90, 80, null, ...slow.slice(1)]), target)
		).toBeUndefined();
	});

	it("needs the last hour to fall by 1 °C/h", () => {
		expect(coolingTime(cooling(falling(1, 30, 70)), target)).toBeGreaterThan(0);
		expect(coolingTime(cooling(falling(0.9, 30, 70)), target)).toBeUndefined();
	});

	it.each([
		["no cooling", null],
		["no samples", cooling([])],
		["too few samples", cooling(falling(90, 4))],
		["a missing newest sample", cooling([...falling(90, 8), null])],
		["a steady temperature", cooling(falling(0, 30))],
		["a slowly rising temperature", cooling(falling(-3, 30))],
		// Still falling over the last hour as a whole.
		[
			"a rising temperature after a fall",
			cooling([...falling(300, 22), ...falling(-5, 8, 590)]),
		],
		["a newest sample at the threshold", cooling(falling(30, 8, 57))],
		["a newest sample below the threshold", cooling(falling(30, 8, 56))],
		[
			"false readings below the room",
			cooling([200, -20, -20, -20, -20, -20, -20, 60]),
		],
	])("is unavailable with %s", (_, samples) => {
		expect(coolingTime(samples, target)).toBeUndefined();
	});

	it("is unavailable with a threshold less than 5 °C above the room", () => {
		const samples = cooling(newton(300));
		const time = (startTemperature: number, threshold: number) =>
			coolingTime(samples, { startTemperature, threshold });
		expect(time(20, 24.9)).toBeUndefined();
		expect(time(20, 25)).toBeGreaterThan(0);
		// The room counts as 25 °C, however warm the start.
		expect(time(180, 29)).toBeUndefined();
		expect(time(180, 30)).toBeGreaterThan(0);
	});
});

describe("roundUp", () => {
	/** 07:15 UTC. */
	const quarter = Date.UTC(2026, 11, 22, 7, 15) / 1000;

	it.each([
		["keeps a time on the quarter hour", 0, "2026-12-22T07:15:00.000Z"],
		["rounds up from just before it", -0.1, "2026-12-22T07:15:00.000Z"],
		["rounds up from just after it", 0.1, "2026-12-22T07:30:00.000Z"],
	])("%s", (_, offset, expected) => {
		expect(roundUp(quarter + offset)?.toISOString()).toBe(expected);
	});
});

describe("coolingFinish", () => {
	it("counts from the newest sample in the kiln's time and rounds up", () => {
		// 0.159 s after 07:15 UTC.
		const at = coolingFinish(
			cooling([800, 797, 794, 791, 788, 785, 782, 779]),
			1_797_822_871,
			target
		);
		expect(at?.toISOString()).toBe("2026-12-22T07:30:00.000Z");
	});

	it.each([
		["no cooling", null],
		["no time left to give", cooling(falling(0, 30))],
		// Finite, so the record is accepted, but later than a Date can hold.
		["a time no Date can hold", cooling([1e12, 1e12, 1e12, 1e12, 1e12 - 1])],
	])("is unavailable with %s", (_, samples) => {
		expect(coolingFinish(samples, 1_797_600_000, target)).toBeUndefined();
	});
});
