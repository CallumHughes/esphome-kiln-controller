import type { ScheduleStep } from "@esphome-kiln-controller/contract";
import { expect, test } from "vitest";
import { schedulePlot as reference } from "../../../web/src/lib/schedule-plot";
import { formatDuration, nearestEndpoint, schedulePlot } from "./schedule-plot";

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
