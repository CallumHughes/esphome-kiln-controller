import {
	FIRING_RECORD_LIMITS,
	FiringRecord,
} from "@esphome-kiln-controller/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { createElement, StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";
import coolingFixture from "../../../../packages/contract/fixtures/firing/cooling.json";
import tail from "../../../../packages/contract/fixtures/firing/cooling-since-8.json";
import coolingTail from "../../../../packages/contract/fixtures/firing/cooling-since-12.json";
import runningFixture from "../../../../packages/contract/fixtures/firing/running.json";
import gapFixture from "../../../../packages/contract/fixtures/firing/running-gap.json";
import firingNone from "../../../../packages/contract/fixtures/response/firing-none.json";
import {
	isFiringRecord,
	RECORD_LIMITS,
	readFiringRecord,
	TOP_UP_GAP,
	useRecordedLine,
} from "./firing-record";

const cooling = FiringRecord.parse(coolingFixture);
const running = FiringRecord.parse(runningFixture);
const gap = FiringRecord.parse(gapFixture);

test("copies the contract's limits", () => {
	expect(RECORD_LIMITS).toEqual(FIRING_RECORD_LIMITS);
});

test.each([cooling, tail, coolingTail, running, gap])(
	"accepts the contract's fixtures",
	(record) => {
		expect(isFiringRecord(record)).toBe(true);
	}
);

const coolingWith = (change: object) => ({
	...cooling,
	cooling: { started_after_s: 545, interval_s: 120, samples: [], ...change },
});

test.each([
	null,
	{},
	[],
	{ ...running, id: 0 },
	{ ...running, started_at: -1 },
	{ ...running, interval_s: 0 },
	{ ...running, interval_s: 90 },
	{ ...running, interval_s: 180 },
	{ ...running, samples: null },
	{ ...running, samples: [20, "21"] },
	{ ...running, samples: new Array(1801).fill(20) },
	{ ...running, cooling: undefined },
	coolingWith({ started_after_s: -1 }),
	coolingWith({ interval_s: 60 }),
	coolingWith({ samples: [{}] }),
	coolingWith({ samples: new Array(721).fill(20) }),
])("refuses a malformed record", (record) => {
	expect(isFiringRecord(record)).toBe(false);
});

/** A kiln that answers `since` as the device does. */
function serve(initial: FiringRecord) {
	const kiln = { record: initial, requests: [] as string[] };
	vi.stubGlobal("fetch", (input: string) => {
		kiln.requests.push(input);
		const since = Number(
			new URL(input, "http://kiln").searchParams.get("since")
		);
		const { record } = kiln;
		return Promise.resolve(
			Response.json({
				...record,
				samples: record.samples.slice(since),
				cooling: record.cooling && {
					...record.cooling,
					samples: record.cooling.samples.slice(
						Math.max(0, since - record.samples.length)
					),
				},
			})
		);
	});
	return kiln;
}

const { signal } = new AbortController();
const since = (count: number) => `/kiln/firing?since=${count}`;

describe("readFiringRecord", () => {
	const read = (copy?: FiringRecord) =>
		readFiringRecord(copy ?? cooling, copy, signal);
	const early: FiringRecord = {
		...cooling,
		samples: cooling.samples.slice(0, 4),
		cooling: null,
	};

	it("reads in full without a copy", async () => {
		const kiln = serve(cooling);
		expect(await read()).toEqual(cooling);
		expect(kiln.requests).toEqual([since(0)]);
	});

	it("tops up a copy across the firing's end in one request", async () => {
		const kiln = serve(cooling);
		expect(await read(early)).toEqual(cooling);
		// The copy's last sample again, to line the two up.
		expect(kiln.requests).toEqual([since(3)]);
	});

	it("tops up the cooling alone", async () => {
		const kiln = serve(cooling);
		const copy = coolingWith({ samples: [100.1, 96.4] });
		expect(await read(copy)).toEqual(cooling);
		expect(kiln.requests).toEqual([since(12)]);
	});

	it("changes nothing when the kiln has nothing new", async () => {
		serve(cooling);
		expect(await read(cooling)).toEqual(cooling);
	});

	it("reads in full again once the kiln has thinned its samples", async () => {
		const kiln = serve(gap);
		const copy: FiringRecord = {
			...gap,
			interval_s: 60,
			samples: [20.8, 21, 22.1, 23, 24.6],
		};
		expect(await read(copy)).toEqual(gap);
		expect(kiln.requests).toEqual([since(4), since(0)]);
	});

	it("keeps samples the kiln lost in a power cut", async () => {
		const copy: FiringRecord = { ...running, samples: [20, 21, 22, 23, 24] };
		const kiln = serve({ ...running, samples: [20, 21] });
		expect(await read(copy)).toEqual(copy);
		// Resumed: the kiln fills what it lost with nulls and carries on.
		kiln.record = {
			...running,
			samples: [20, 21, null, null, null, null, 26],
		};
		expect((await read(copy)).samples).toEqual([20, 21, 22, 23, 24, null, 26]);
	});

	it("lines the cooling up when the firing ended short of the copy", async () => {
		const kiln = serve({ ...cooling, samples: [20, null, 38.1] });
		const copy = {
			...early,
			samples: [20, 28.4, 38.1, 48, 58, 68],
		};
		const record = await read(copy);
		expect(kiln.requests).toEqual([since(5), since(0)]);
		expect(record.samples).toEqual([20, 28.4, 38.1]);
		expect(record.cooling).toEqual(cooling.cooling);
	});

	it("keeps cooling the kiln lost, and fills it in once it carries on", async () => {
		const kiln = serve(coolingWith({ samples: [100.1] }));
		expect(await read(cooling)).toEqual(cooling);
		kiln.record = coolingWith({
			samples: [100.1, null, null, null, null, null, 75],
		});
		expect((await read(cooling)).cooling?.samples).toEqual([
			100.1,
			96.4,
			92.9,
			89.5,
			null,
			83.2,
			75,
		]);
		kiln.record = { ...cooling, cooling: null };
		expect(await read(cooling)).toEqual(cooling);
	});

	it("keeps a thinned copy when the kiln lost the whole record", async () => {
		serve({ ...gap, interval_s: 60, samples: [] });
		expect(await read(gap)).toEqual(gap);
	});

	it("replaces the copy when the start wasn't timed", async () => {
		const record: FiringRecord = { ...cooling, started_at: 0 };
		const kiln = serve(record);
		const copy = { ...record, samples: [500, 600], cooling: null };
		expect(await read(copy)).toEqual(record);
		expect(kiln.requests).toEqual([since(0)]);
	});

	it.each([{ id: 5 }, { started_at: cooling.started_at + 1 }])(
		"refuses another firing's record %j",
		async (other) => {
			serve({ ...cooling, ...other });
			await expect(
				readFiringRecord(cooling, undefined, signal)
			).rejects.toThrow("No record of this firing");
			await expect(readFiringRecord(cooling, early, signal)).rejects.toThrow(
				"No record of this firing"
			);
		}
	);
});

describe("useRecordedLine", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		cleanup();
		vi.useRealTimers();
	});

	interface Props {
		connected?: boolean;
		ended?: boolean;
		firing?: { id: number; started_at: number };
		updatedAt?: number;
	}

	function render(
		initialProps: Props = {},
		client = new QueryClient(),
		strict = false
	) {
		const wrapper = ({ children }: { children: ReactNode }) => {
			const app = createElement(QueryClientProvider, { client }, children);
			return strict ? createElement(StrictMode, null, app) : app;
		};
		const hook = renderHook(
			({
				connected = true,
				ended = false,
				firing = cooling,
				updatedAt = 0,
			}: Props) => useRecordedLine(firing, { connected, ended, updatedAt }),
			{ initialProps, wrapper }
		);
		const points = () => hook.result.current?.points.length;
		return { ...hook, client, points };
	}
	const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

	it("reads once across polls, then after a gap in the readings", async () => {
		const kiln = serve({ ...cooling, cooling: null });
		const { points, rerender, result } = render();
		await settle();
		expect(points()).toBe(10);
		const line = result.current;
		for (let updatedAt = 5000; updatedAt <= 600_000; updatedAt += 5000) {
			rerender({ updatedAt });
		}
		await settle();
		expect(kiln.requests).toHaveLength(1);
		// The same line, so the chart has nothing to draw again.
		expect(result.current).toBe(line);
		rerender({ connected: false, updatedAt: 600_000 });
		rerender({ updatedAt: 600_000 + TOP_UP_GAP });
		await settle();
		expect(kiln.requests).toHaveLength(1);
		rerender({ updatedAt: 600_001 + 2 * TOP_UP_GAP });
		await settle();
		expect(kiln.requests).toEqual([since(0), since(9)]);
	});

	it("tops up when the firing ends, keeping its line meanwhile", async () => {
		const kiln = serve({ ...cooling, cooling: null });
		const { points, rerender } = render();
		await settle();
		kiln.record = cooling;
		rerender({ ended: true });
		expect(points()).toBe(10);
		await settle();
		expect(points()).toBe(16);
		expect(kiln.requests).toEqual([since(0), since(9)]);
	});

	it("shows its copy on a remount and tops it up", async () => {
		const kiln = serve({ ...cooling, samples: [20, 28.4], cooling: null });
		const first = render();
		await settle();
		first.unmount();
		// Long past TanStack Query's default garbage collection.
		await settle(3_600_000);
		kiln.record = cooling;
		const second = render({ connected: false }, first.client);
		expect(second.points()).toBe(2);
		await settle();
		expect(kiln.requests).toHaveLength(1);
		second.rerender({});
		await settle();
		expect(second.points()).toBe(16);
		expect(kiln.requests).toEqual([since(0), since(1)]);
	});

	it("reads under StrictMode, which mounts twice", async () => {
		serve(cooling);
		const { points } = render({}, undefined, true);
		await settle();
		expect(points()).toBe(16);
	});

	it("never shows a reply that lands after the firing changed", async () => {
		const { promise, resolve } = Promise.withResolvers<Response>();
		const read = vi
			.fn<typeof fetch>()
			.mockReturnValueOnce(promise)
			.mockResolvedValue(Response.json(firingNone, { status: 404 }));
		vi.stubGlobal("fetch", read);
		const { points, rerender } = render();
		await settle();
		rerender({ firing: running });
		resolve(Response.json(cooling));
		await settle();
		expect(points()).toBeUndefined();
		expect(read).toHaveBeenCalledTimes(2);
	});

	it("ignores a newer firing's record", async () => {
		serve({ ...cooling, id: cooling.id + 1 });
		const { points } = render();
		await settle(60_000);
		expect(points()).toBeUndefined();
	});

	it.each([
		["a 404", () => Response.json(firingNone, { status: 404 }), 1],
		["a page that isn't JSON", () => new Response("Not here"), 1],
		["a malformed record", () => Response.json({ ...cooling, samples: 1 }), 1],
		["an HTTP 500", () => new Response(null, { status: 500 }), 3],
		["no answer", () => Response.error(), 3],
	] as const)("gives up quietly after %s", async (_, reply, requests) => {
		const read = vi.fn(() => {
			const response = reply();
			return response.type === "error"
				? Promise.reject(new TypeError("offline"))
				: Promise.resolve(response);
		});
		vi.stubGlobal("fetch", read);
		const { points } = render();
		await settle(600_000);
		expect(points()).toBeUndefined();
		expect(read).toHaveBeenCalledTimes(requests);
	});

	it("keeps its line when a top-up fails", async () => {
		serve(cooling);
		const { points, rerender } = render();
		await settle();
		vi.stubGlobal("fetch", async () =>
			Response.json(firingNone, { status: 404 })
		);
		rerender({ updatedAt: TOP_UP_GAP + 1 });
		await settle();
		expect(points()).toBe(16);
	});

	it("doesn't ask firmware without firing ids", async () => {
		const kiln = serve(cooling);
		render({ firing: { id: 0, started_at: cooling.started_at } });
		await settle();
		expect(kiln.requests).toEqual([]);
	});

	it("forgets an untimed firing's record when unmounted", async () => {
		const untimed = { ...cooling, started_at: 0 };
		serve(untimed);
		const first = render({ ended: true, firing: untimed });
		await settle();
		expect(first.points()).toBe(16);
		first.unmount();
		await settle(1);
		const second = render(
			{ connected: false, ended: true, firing: untimed },
			first.client
		);
		expect(second.points()).toBeUndefined();
	});
});
