import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import cooling from "../../../../packages/contract/fixtures/firing/cooling.json";
import running from "../../../../packages/contract/fixtures/firing/running.json";
import gap from "../../../../packages/contract/fixtures/firing/running-gap.json";
import {
	isolatedSamples,
	liveTail,
	recordedLine,
	splitCooling,
	useMeasuredTrace,
} from "./measured-trace";

afterEach(cleanup);

function trace(duration = 3600) {
	return renderHook(
		(seconds: number) =>
			useMeasuredTrace({ seconds, measured: seconds + 20 }, duration),
		{ initialProps: 0 }
	);
}

test("joins the latest reading between samples and drops readings from the past", () => {
	const { result, rerender } = trace();
	for (const seconds of [5, 10, 30, 35]) {
		rerender(seconds);
	}
	expect(result.current.map((point) => point.seconds)).toEqual([0, 30, 35]);
	rerender(61);
	rerender(20);
	expect(result.current.map((point) => point.seconds)).toEqual([0, 30, 61]);
});

test("marks isolated readings without connecting them across outages", () => {
	const { result, rerender } = trace();
	rerender(600);
	rerender(1200);
	rerender(1210);
	expect(result.current.map((point) => point.measured)).toEqual([
		20,
		null,
		620,
		null,
		1220,
		1230,
	]);
	expect(isolatedSamples(result.current)).toEqual([
		{ seconds: 0, measured: 20 },
		{ seconds: 600, measured: 620 },
	]);
});

test("thins a continuous 60-hour firing in overtime without creating gaps", () => {
	const { result, rerender } = trace(60 * 3600);
	for (let index = 1; index <= 1500; index += 1) {
		rerender(index * 145);
	}
	expect(result.current).toHaveLength(751);
	expect(result.current[0]?.seconds).toBe(0);
	expect(result.current.at(-1)?.seconds).toBe(217_500);
	expect(result.current.every((point) => point.measured !== null)).toBe(true);
});

test("preserves real gaps through thinning", () => {
	const { result, rerender } = trace();
	for (let index = 1; index < 1500; index += 1) {
		rerender(index * 30 + 600);
	}
	expect(result.current).toHaveLength(752);
	expect(result.current[1]?.measured).toBeNull();
	expect(result.current.at(-1)?.seconds).toBe(45_570);
});

test("places recorded samples by time, keeping nulls as gaps", () => {
	const line = recordedLine(gap);
	expect(line?.spacing).toBe(120);
	expect(line?.points.slice(3, 8)).toEqual([
		{ seconds: 360, measured: 27.3 },
		{ seconds: 480, measured: null },
		{ seconds: 600, measured: null },
		{ seconds: 720, measured: null },
		{ seconds: 840, measured: 28 },
	]);
});

test("places the cooling from the firing's end", () => {
	const line = recordedLine(cooling);
	expect(line?.points.slice(9, 12)).toEqual([
		{ seconds: 540, measured: 100 },
		{ seconds: 545, measured: 100.1 },
		{ seconds: 665, measured: 96.4 },
	]);
	expect(line?.points.at(-1)).toEqual({ seconds: 1145, measured: 83.2 });
	expect(line?.coolingFrom).toBe(545);
	expect(recordedLine(running)?.coolingFrom).toBeUndefined();
});

test("splits the line where the cooling starts, meeting at its first sample", () => {
	const line = recordedLine(cooling);
	const points = line?.points ?? [];
	const split = splitCooling(points, line?.coolingFrom);
	expect(split.firing).toEqual(points.slice(0, 11));
	expect(split.cooling).toEqual(points.slice(10));
	expect(splitCooling(points)).toEqual({ firing: points, cooling: [] });
});

test.each([
	["the firing's last sample", [20, null], [100, 99], 2],
	["the cooling's first sample", [20, 21], [null, 99], 2],
])("keeps the two apart when %s is missing", (_, samples, cooled, length) => {
	const line = recordedLine({
		...cooling,
		samples,
		cooling: { ...cooling.cooling, samples: cooled },
	});
	const split = splitCooling(line?.points ?? [], line?.coolingFrom);
	expect(split.firing).toHaveLength(length);
	expect(split.cooling.map(({ measured }) => measured)).toEqual(cooled);
});

test("ends the recorded line at a reading", () => {
	const line = recordedLine({ ...running, samples: [20, null, 22, null] });
	expect(line?.points.at(-1)).toEqual({ seconds: 120, measured: 22 });
	expect(recordedLine({ ...running, samples: [] })).toBeUndefined();
	expect(recordedLine({ ...running, samples: [null] })).toBeUndefined();
});

test("carries the recorded line on with later live readings", () => {
	// Its last sample is at 300 s.
	const recorded = recordedLine(running);
	const last = { seconds: 300, measured: 26.9 };
	const live = [
		{ seconds: 200, measured: 24 },
		{ seconds: 310, measured: 27 },
		{ seconds: 340, measured: 28 },
	];
	expect(liveTail(recorded, live)).toEqual([last, ...live.slice(1)]);
	expect(liveTail(recorded, live.slice(0, 1))).toEqual([]);
	expect(liveTail(undefined, live)).toBe(live);
	// After an outage the live line starts on its own.
	const later = [
		{ seconds: 250, measured: 24 },
		{ seconds: 400, measured: null },
		{ seconds: 600, measured: 30 },
	];
	expect(liveTail(recorded, later)).toEqual([later[2]]);
});

test("breaks the line where the kiln recorded a missing sample", () => {
	const recorded = recordedLine({
		...running,
		samples: [101, null, null],
	});
	const after = { seconds: 135, measured: 90 };
	// Within the slack, but the kiln was off at 60 and 120 s.
	expect(liveTail(recorded, [after])).toEqual([after]);
	expect(liveTail(recorded, [{ seconds: 50, measured: 100 }, after])).toEqual([
		{ seconds: 0, measured: 101 },
		{ seconds: 50, measured: 100 },
		{ seconds: 60, measured: null },
		after,
	]);
});

test("bridges a short wait for the kiln's next sample", () => {
	const recorded = recordedLine({ ...running, samples: [101] });
	const after = { seconds: 135, measured: 90 };
	expect(liveTail(recorded, [after])).toEqual([
		{ seconds: 0, measured: 101 },
		after,
	]);
});

test("ends the live line at its first reading at or below a limit", () => {
	const { result, rerender } = renderHook(
		([seconds, measured]: [number, number]) =>
			useMeasuredTrace({ seconds, measured }, 86_400, 50),
		{ initialProps: [0, 50.2] as [number, number] }
	);
	rerender([5, 50.1]);
	rerender([10, 49.9]);
	rerender([15, 49.8]);
	rerender([200, 50.1]);
	expect(result.current).toEqual([
		{ seconds: 0, measured: 50.2 },
		{ seconds: 10, measured: 49.9 },
	]);
});
