import type { ScheduleStep } from "@esphome-kiln-controller/contract";
import { expect, test } from "vitest";
import { schedulePlot as reference } from "../../../web/src/lib/schedule-plot";
import {
	elapsedTick,
	formatDuration,
	nearestEndpoint,
	remainingSeconds,
	schedulePlot,
	timeTicks,
} from "./schedule-plot";

const cases: ScheduleStep[][] = [
	[[100, 600, 0]],
	[[150, 10, 30]],
	[
		[160, 900, 60],
		[300, 1200, 0],
		[75, 650, 15],
	],
	[
		[50, 20, 0],
		[80, 20, 30],
		[40, 20, 0],
	],
	[
		[9999, 21, 0],
		[1, 1400, 43_200],
		[7, 1, 1],
	],
];

test("matches Svelte times and temperatures after combining coincident points", () => {
	for (const steps of cases) {
		const {
			data: [times, temperatures],
			durationSeconds,
		} = reference(steps, 0, 20);
		const plot = schedulePlot(steps, 20);
		expect(plot.durationSeconds).toBe(durationSeconds);
		expect(
			plot.points.map((point) => [point.seconds, point.temperature])
		).toEqual(
			times
				.map((time, index) => [time, temperatures[index]])
				.filter((_, index) => times[index] !== times[index - 1])
		);
	}
});

test("snaps by elapsed time with one stop per distinct endpoint", () => {
	const { points } = schedulePlot(
		[
			[100, 220, 0],
			[30, 220, 5],
		],
		20
	);
	expect(points.map((point) => point.phase)).toEqual([
		"Start",
		"Ramp end",
		"Hold end",
	]);
	expect(
		[-1, 3600, 3601, 7300, 7400, 8000].map((time) =>
			nearestEndpoint(points, time)
		)
	).toEqual([0, 0, 1, 1, 2, 2]);
});

test("formats short and multi-day schedules without rounding to 60 minutes", () => {
	expect([0, 0.36, 30, 3599, 90_000].map(formatDuration)).toEqual([
		"0s",
		"<1s",
		"30s",
		"1h 0m",
		"25h 0m",
	]);
});

test("puts firing ticks on whole local hours, as many as the width allows", () => {
	// 22:41:10 for 12 hours.
	const start = new Date(2026, 11, 19, 22, 41, 10).getTime() / 1000;
	const at = (ticks: number[]) =>
		ticks.map((seconds) => new Date((start + seconds) * 1000).getHours());
	expect(at(timeTicks(43_200, 13, start))).toEqual([
		23, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
	]);
	expect(at(timeTicks(43_200, 7, start))).toEqual([0, 2, 4, 6, 8, 10]);
	expect(at(timeTicks(43_200, 3, start))).toEqual([0, 6]);
	expect(timeTicks(43_200, 7, start)[0]).toBe(4730);
	// Starting on the hour includes the start.
	expect(timeTicks(10_800, 4, start + 1130)).toEqual([0, 3600, 7200, 10_800]);
});

test("uses round minutes on short firings and bounds long holds", () => {
	const start = new Date(2026, 11, 19, 9, 41, 10).getTime() / 1000;
	// Every 5 minutes from 09:45, then every 10 from 09:50.
	expect(timeTicks(1500, 6, start)).toEqual([230, 530, 830, 1130, 1430]);
	expect(timeTicks(1500, 3, start)).toEqual([530, 1130]);
	const long = timeTicks(30 * 86_400, 8, start);
	expect(long.length).toBeLessThanOrEqual(8);
	expect(new Date((start + (long[0] ?? 0)) * 1000).getHours()).toBe(0);
});

test("puts elapsed ticks on round steps from the start", () => {
	expect(timeTicks(45_555, 6)).toEqual([0, 10_800, 21_600, 32_400, 43_200]);
	expect(timeTicks(0.36, 2)).toEqual([0, 0.2]);
	expect(timeTicks(0.36, 4)).toEqual([0, 0.1, 0.2, 0.3]);
	expect([0.3, 30, 300, 3600, 5400].map(elapsedTick)).toEqual([
		"0.3s",
		"30s",
		"5m",
		"1h",
		"1h 30m",
	]);
});

test("keeps short schedule ticks distinct at the displayed precision", () => {
	const labels = timeTicks(120, 13).map(elapsedTick);
	expect(new Set(labels).size).toBe(13);
	expect(labels.slice(6, 9)).toEqual(["1m", "1m 10s", "1m 20s"]);

	const start = new Date(2026, 11, 19, 9, 41, 10).getTime() / 1000;
	expect(timeTicks(300, 13, start)).toEqual([50, 110, 170, 230, 290]);
	expect(timeTicks(5, 13, start)).toEqual([0, 1, 2, 3, 4, 5]);
});

test("counts the time left from the kiln's step and setpoint", () => {
	const steps: ScheduleStep[] = [
		[80, 600, 0],
		[150, 1000, 15],
		[150, 700, 30],
	];
	const { durationSeconds } = schedulePlot(steps, 21);
	expect(remainingSeconds(steps, 0, 21, 21)).toBe(durationSeconds);
	// Mid-ramp: the rest of the ramp, then every later step.
	expect(remainingSeconds(steps, 0, 21, 318.75)).toBe(12_656.25 + 19_500);
	// At the target the hold may have started, so it is not counted.
	expect(remainingSeconds(steps, 1, 21, 1000)).toBe(9000);
	expect(remainingSeconds(steps, 1, 21, 900)).toBe(2400 + 900 + 9000);
	// A setpoint outside the ramp counts from the ramp's start.
	expect(remainingSeconds(steps, 2, 21, 20)).toBe(7200 + 1800);
	expect(remainingSeconds(steps, 3, 21, 700)).toBe(0);
});
