import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { isolatedSamples, useMeasuredTrace } from "./measured-trace";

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
