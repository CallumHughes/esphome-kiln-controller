import type { LastFiring } from "@esphome-kiln-controller/contract";
import {
	FIRING_RECORD_LIMITS,
	FiringRecord,
	KilnState,
} from "@esphome-kiln-controller/contract";
import { stepsHash } from "@esphome-kiln-controller/contract/steps-hash";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { createElement, StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";
import coolingFixture from "../../../../packages/contract/fixtures/firing/cooling.json";
import tail from "../../../../packages/contract/fixtures/firing/cooling-since-8.json";
import coolingTail from "../../../../packages/contract/fixtures/firing/cooling-since-12.json";
import moreFixture from "../../../../packages/contract/fixtures/firing/more.json";
import noTraceFixture from "../../../../packages/contract/fixtures/firing/no-trace.json";
import runningFixture from "../../../../packages/contract/fixtures/firing/running.json";
import gapFixture from "../../../../packages/contract/fixtures/firing/running-gap.json";
import firingNone from "../../../../packages/contract/fixtures/response/firing-none.json";
import heating from "../../../../packages/contract/fixtures/state/heating-ramp.json";
import idle from "../../../../packages/contract/fixtures/state/idle.json";
import lastCooling from "../../../../packages/contract/fixtures/state/last-cooling.json";
import interrupted from "../../../../packages/contract/fixtures/state/recovery-eligible-hold.json";
import { useCancelFiring } from "./firing";

import {
	COOLING_STALE,
	isFiringRecord,
	READ_LIMITS,
	RECORD_LIMITS,
	RECORD_POLL_INTERVAL,
	readFiringRecord,
	TOP_UP_GAP,
	useFiringRecord,
} from "./firing-record";
import { firingRecordKey, useKilnState } from "./kiln-state";

function summary({
	id,
	schedule,
	started_at,
	start_temperature,
}: FiringRecord) {
	return {
		id,
		started_at,
		start_temperature,
		schedule: { name: schedule.name, steps_hash: stepsHash(schedule.steps) },
	};
}

const cooling = FiringRecord.parse(coolingFixture);
const running = FiringRecord.parse(runningFixture);
const gap = FiringRecord.parse(gapFixture);
const noTrace = FiringRecord.parse(noTraceFixture);

/** What /kiln/state says about a firing once it has ended. */
function lastFiring({ ended_at, id, outcome }: FiringRecord): LastFiring {
	return { id, ended_at: ended_at ?? 0, outcome: outcome ?? "completed" };
}

const notEnded = {
	outcome: null,
	ended_at: null,
	peak_temperature: null,
	cooling: null,
} as const;

test("copies the contract's limits", () => {
	expect(RECORD_LIMITS).toEqual(FIRING_RECORD_LIMITS);
});

test.each([cooling, tail, coolingTail, running, gap, moreFixture, noTrace])(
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
	{ ...running, interval_s: 60 * 2 ** 27 },
	{ ...running, started_at: 2 ** 32 },
	{ ...running, schedule: undefined },
	{ ...running, start_temperature: null },
	{ ...running, schedule: { name: 1, steps: running.schedule.steps } },
	...[
		null,
		[],
		[null],
		[[1, 2]],
		[[0, 600, 0]],
		[[80, 600, 50_000]],
		[[80, 600.5, 0]],
	].map((steps) => ({ ...running, schedule: { name: "Test", steps } })),
	coolingWith({ started_after_s: 2 ** 32 }),
	{ ...running, samples: null },
	{ ...running, samples: [20, "21"] },
	{ ...running, samples: new Array(481).fill(20) },
	{ ...running, cooling: undefined },
	coolingWith({ started_after_s: -1 }),
	coolingWith({ interval_s: 60 }),
	coolingWith({ samples: [{}] }),
	coolingWith({ samples: new Array(471).fill(20) }),
	{ ...running, outcome: undefined },
	{ ...running, outcome: "cancelled" },
	{ ...running, ended_at: 0 },
	{ ...running, peak_temperature: 20 },
	{ ...cooling, ...notEnded, cooling: cooling.cooling },
	{ ...cooling, outcome: "stopped" },
	{ ...cooling, ended_at: null },
	{ ...cooling, ended_at: -1 },
	{ ...cooling, ended_at: 2 ** 32 },
	{ ...cooling, peak_temperature: null },
	{ ...cooling, peak_temperature: "100" },
	{ ...running, more: undefined },
	{ ...running, more: 1 },
])("refuses a malformed record", (record) => {
	expect(isFiringRecord(record)).toBe(false);
});

/** A kiln that answers `since` as the device does, `size` samples a page. */
function serve(
	initial: FiringRecord,
	size: number = RECORD_LIMITS.page.samples
) {
	const kiln = {
		/** Runs before each answer, with the number of requests so far. */
		before: (_request: number): void => undefined,
		record: initial,
		requests: [] as string[],
	};
	vi.stubGlobal("fetch", (input: string) => {
		kiln.requests.push(input);
		kiln.before(kiln.requests.length);
		const from = Number(
			new URL(input, "http://kiln").searchParams.get("since")
		);
		const { cooling: cooled, samples } = kiln.record;
		const end = from + size;
		const total = samples.length + (cooled?.samples.length ?? 0);
		return Promise.resolve(
			Response.json({
				...kiln.record,
				samples: samples.slice(from, end),
				cooling: cooled && {
					...cooled,
					samples: cooled.samples.slice(
						Math.max(0, from - samples.length),
						Math.max(0, end - samples.length)
					),
				},
				more: end < total,
			})
		);
	});
	return kiln;
}

const { signal } = new AbortController();
const since = (count: number) => `/kiln/firing?since=${count}`;

const otherFirings = [
	{ id: 5 },
	{ started_at: cooling.started_at + 1 },
	{ start_temperature: 21 },
	{ schedule: { ...cooling.schedule, name: "Other" } },
	{ schedule: { ...cooling.schedule, steps: [[600, 101, 1]] } },
] as Partial<FiringRecord>[];

describe("readFiringRecord", () => {
	const read = (copy?: FiringRecord) =>
		readFiringRecord(summary(copy ?? cooling), copy, signal);
	const early: FiringRecord = {
		...cooling,
		...notEnded,
		samples: cooling.samples.slice(0, 4),
	};

	it("reads in full without a copy", async () => {
		const kiln = serve(cooling);
		expect(await read()).toEqual(cooling);
		expect(kiln.requests).toEqual([since(0)]);
	});

	it.each(otherFirings)(
		"ignores a stale copy and reads from zero %j",
		async (other) => {
			const kiln = serve(cooling);
			const stale = { ...cooling, ...other };
			expect(await readFiringRecord(summary(cooling), stale, signal)).toEqual(
				cooling
			);
			expect(kiln.requests).toEqual([since(0)]);
		}
	);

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

	const count = (length: number, first = 0) =>
		Array.from({ length }, (_, index) => first + index);
	// As long as a record gets: 6 pages.
	const longest: FiringRecord = {
		...cooling,
		interval_s: 120,
		samples: count(1800),
		cooling: {
			started_after_s: 215_999,
			interval_s: 120,
			samples: count(720, 5000),
		},
	};

	it("reads the longest record page by page, one crossing into the cooling", async () => {
		const kiln = serve(longest);
		expect(await read({ ...longest, samples: [], cooling: null })).toEqual(
			longest
		);
		expect(kiln.requests).toEqual([0, 480, 960, 1440, 1920, 2400].map(since));
	});

	it("follows pages shorter than the limit", async () => {
		const kiln = serve(cooling, 3);
		expect(await read()).toEqual(cooling);
		expect(kiln.requests).toEqual([0, 3, 6, 9, 12, 15].map(since));
	});

	it("tops up over several pages, one crossing into the cooling", async () => {
		const kiln = serve(cooling, 4);
		expect(await read(early)).toEqual(cooling);
		expect(kiln.requests).toEqual([3, 7, 11, 15].map(since));
	});

	it("carries on when the firing ends between pages", async () => {
		const kiln = serve({ ...cooling, cooling: null }, 4);
		kiln.before = (request) => {
			if (request === 3) {
				kiln.record = cooling;
			}
		};
		expect(await read()).toEqual(cooling);
		expect(kiln.requests).toEqual([0, 4, 8, 12].map(since));
	});

	it("starts again when the samples are thinned between pages", async () => {
		const kiln = serve({ ...gap, interval_s: 60 }, 4);
		kiln.before = (request) => {
			if (request === 2) {
				kiln.record = gap;
			}
		};
		expect(await readFiringRecord(summary(gap), undefined, signal)).toEqual(
			gap
		);
		expect(kiln.requests).toEqual([0, 4, 0, 4, 8].map(since));
	});

	it("reads in full when the samples are thinned during a top-up", async () => {
		const copy: FiringRecord = { ...gap, interval_s: 60, samples: [20.8, 21] };
		const kiln = serve({ ...gap, interval_s: 60 }, 5);
		kiln.before = (request) => {
			if (request === 2) {
				kiln.record = gap;
			}
		};
		expect(await read(copy)).toEqual(gap);
		expect(kiln.requests).toEqual([1, 6, 0, 5].map(since));
	});

	it("gives up on a record that keeps changing", async () => {
		const kiln = serve(gap, 4);
		kiln.before = (request) => {
			kiln.record = { ...gap, interval_s: request % 2 ? 60 : 120 };
		};
		await expect(
			readFiringRecord(summary(gap), undefined, signal)
		).rejects.toThrow();
		expect(kiln.requests).toHaveLength(2 * (1 + READ_LIMITS.restarts));
	});

	// The fewest samples the kiln sends while more remain.
	const SHORTEST = 60;
	const everyPage = Array.from({ length: 42 }, (_, page) =>
		since(page * SHORTEST)
	);

	it("reads the longest record in the shortest pages", async () => {
		const kiln = serve(longest, SHORTEST);
		expect(await read()).toEqual(longest);
		expect(kiln.requests).toEqual(everyPage);
	});

	it("allows every page again after a restart", async () => {
		const kiln = serve({ ...longest, interval_s: 60 }, SHORTEST);
		kiln.before = (request) => {
			// Thinned just before the last page.
			if (request === 42) {
				kiln.record = longest;
			}
		};
		expect(await read()).toEqual(longest);
		expect(kiln.requests).toEqual([...everyPage, ...everyPage]);
	});

	it("gives up on a record that never ends", async () => {
		const requests: string[] = [];
		vi.stubGlobal("fetch", (url: string) => {
			requests.push(url);
			return Promise.resolve(
				Response.json({
					...cooling,
					samples: count(SHORTEST),
					cooling: null,
					more: true,
				})
			);
		});
		await expect(read()).rejects.toThrow("Too many pages");
		expect(requests).toEqual(everyPage);
	});

	it("gives up on a page that says more but has no samples", async () => {
		const kiln = serve(cooling, 0);
		await expect(read()).rejects.toThrow();
		await expect(read(early)).rejects.toThrow();
		expect(kiln.requests).toHaveLength(2);
	});

	it.each(otherFirings)(
		"gives up when the firing changes between pages %j",
		async (other) => {
			const kiln = serve(cooling, 4);
			kiln.before = (request) => {
				if (request === 2) {
					kiln.record = { ...cooling, ...other };
				}
			};
			await expect(
				readFiringRecord(summary(cooling), undefined, signal)
			).rejects.toThrow("No record of this firing");
			expect(kiln.requests).toHaveLength(2);
		}
	);

	it("stops asking once cancelled", async () => {
		const kiln = serve(cooling, 4);
		const controller = new AbortController();
		kiln.before = () => controller.abort();
		await expect(
			readFiringRecord(summary(cooling), undefined, controller.signal)
		).rejects.toThrow();
		expect(kiln.requests).toHaveLength(1);
	});

	it.each([
		{ interval_s: 60 * 2 ** 26, samples: [20, 21] },
		{ samples: new Array(1801).fill(20) },
		{
			cooling: {
				started_after_s: 2 ** 32 - 100,
				interval_s: 120,
				samples: [20],
			},
		},
		{
			cooling: {
				started_after_s: 545,
				interval_s: 120,
				samples: new Array(721).fill(20),
			},
		},
	])("refuses a record that runs past any firing", async (odd) => {
		serve({ ...cooling, ...odd });
		await expect(read()).rejects.toThrow("longer than any firing");
	});

	it("replaces the copy when the start wasn't timed", async () => {
		const record: FiringRecord = { ...cooling, started_at: 0 };
		const kiln = serve(record);
		const copy = { ...record, samples: [500, 600], cooling: null };
		expect(await read(copy)).toEqual(record);
		expect(kiln.requests).toEqual([since(0)]);
	});

	it.each(otherFirings)("refuses another firing's record %j", async (other) => {
		serve({ ...cooling, ...other });
		await expect(
			readFiringRecord(summary(cooling), undefined, signal)
		).rejects.toThrow("No record of this firing");
		await expect(
			readFiringRecord(summary(cooling), early, signal)
		).rejects.toThrow("No record of this firing");
	});

	const readEnded = (copy?: FiringRecord) =>
		readFiringRecord(lastFiring(cooling), copy, signal);

	it("tops up a running copy for the ended firing it matches", async () => {
		const kiln = serve(cooling);
		// All of the reply's, the end fields included.
		expect(await readEnded(early)).toEqual(cooling);
		expect(kiln.requests).toEqual([since(3)]);
	});

	it.each(otherFirings.filter((other) => !("id" in other)))(
		"reads an ended firing from zero when the copy was another's %j",
		async (other) => {
			const kiln = serve(cooling);
			const copy = { ...early, ...other, samples: [500, 501, 502, 503] };
			expect(await readEnded(copy)).toEqual(cooling);
			expect(kiln.requests).toEqual([since(3), since(0)]);
			// Too short to top up, so there's no tail to tell them apart by. The
			// copy mustn't fill the kiln's gaps either.
			kiln.requests.length = 0;
			kiln.record = { ...cooling, samples: [null, 28.4] };
			expect(await readEnded({ ...copy, samples: [500] })).toEqual(kiln.record);
			expect(kiln.requests).toEqual([since(0)]);
		}
	);

	it("takes the end from the kiln however much of the trace it lost", async () => {
		const { outcome, ended_at, peak_temperature } = cooling;
		const end = { outcome, ended_at, peak_temperature };
		const kiln = serve({ ...cooling, samples: [], cooling: null });
		expect(await readEnded(early)).toEqual({ ...early, ...end });
		const thinned = { ...early, interval_s: 120 };
		expect(await readEnded(thinned)).toEqual({ ...thinned, ...end });
		// The same for a copy that has cooling, topped up or read in full.
		const old = { ...cooling, peak_temperature: 1, cooling: cooling.cooling };
		expect(await readEnded(old)).toEqual(cooling);
		kiln.record = { ...cooling, cooling: null };
		expect(await readEnded(old)).toEqual(cooling);
		kiln.record = cooling;
		expect(await readEnded(old)).toEqual(cooling);
	});

	it.each([
		["id", { id: 5 }],
		["end", { ended_at: 1_797_600_546 }],
		["outcome", { outcome: "cancelled" }],
		["lack of an end", notEnded],
	] as const)(
		"refuses a record with another %s for an ended firing",
		async (_, other) => {
			serve({ ...cooling, ...other });
			await expect(readEnded()).rejects.toThrow("No record of this firing");
			await expect(readEnded(early)).rejects.toThrow(
				"No record of this firing"
			);
		}
	);

	it.each(otherFirings.filter((other) => !("id" in other)))(
		"never joins the pages of two firings that ended alike %j",
		async (other) => {
			const kiln = serve(cooling, 4);
			kiln.before = (request) => {
				if (request === 2) {
					kiln.record = { ...cooling, ...other };
				}
			};
			await expect(readEnded()).rejects.toThrow("No record of this firing");
		}
	);

	it("reads an ended firing without a trace", async () => {
		serve(noTrace);
		expect(
			await readFiringRecord(lastFiring(noTrace), undefined, signal)
		).toEqual(noTrace);
	});
});

describe("useFiringRecord", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		cleanup();
		vi.useRealTimers();
	});

	interface Props {
		connected?: boolean;
		endedAt?: number;
		firing?: FiringRecord;
		/** No firing to read, as while one awaits review. */
		none?: boolean;
		recording?: boolean;
		unbrokenSince?: number;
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
		const latest: { record?: ReturnType<typeof useFiringRecord> } = {};
		const hook = renderHook(
			({
				connected = true,
				recording = false,
				endedAt,
				firing = cooling,
				none = false,
				unbrokenSince = 0,
				updatedAt = 0,
			}: Props) => {
				const target =
					endedAt === undefined
						? summary(firing)
						: lastFiring({ ...firing, ended_at: endedAt });
				const record = useFiringRecord(none ? undefined : target, {
					connected,
					recording,
					unbrokenSince,
					updatedAt,
				});
				latest.record = record;
				return record.line;
			},
			{ initialProps, wrapper }
		);
		const points = () => hook.result.current?.points.length;
		return { ...hook, client, latest, points };
	}
	const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

	/** Reads this state as every page does, while /kiln/firing stays as it is. */
	async function readState(client: QueryClient, state: KilnState) {
		const answer = fetch;
		vi.stubGlobal("fetch", async () => Response.json(state));
		const wrapper = ({ children }: { children: ReactNode }) =>
			createElement(QueryClientProvider, { client }, children);
		const { unmount } = renderHook(
			() => useKilnState({ refetchOnMount: "always" }),
			{ wrapper }
		);
		await settle();
		unmount();
		vi.stubGlobal("fetch", answer);
	}
	const running4 = KilnState.parse({ ...heating, id: cooling.id });
	const reviewing4 = KilnState.parse({
		...interrupted,
		recovery: { ...interrupted.recovery, id: cooling.id },
	});
	const end = cooling.started_at + 545;

	it("reads once across readings while nothing is recorded, then after a gap in the readings", async () => {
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

	it("tops up when the firing ends, showing nothing until the reply", async () => {
		const kiln = serve({ ...cooling, cooling: null });
		const { latest, points, rerender } = render();
		await settle();
		expect(latest.record?.summary?.peak_temperature).toBeNull();
		kiln.record = cooling;
		rerender({ endedAt: end });
		expect(points()).toBeUndefined();
		expect(latest.record?.summary).toBeUndefined();
		expect(latest.record?.steps).toBeUndefined();
		expect(latest.record?.loading).toBe(true);
		await settle();
		expect(points()).toBe(16);
		expect(latest.record?.summary).toEqual({
			name: "Drying",
			peak_temperature: 100.4,
			start_temperature: 20,
			started_at: cooling.started_at,
		});
		expect(kiln.requests).toEqual([since(0), since(9)]);
	});

	it("replaces cooling after a resume even at the same end time", async () => {
		const kiln = serve(coolingWith({ samples: [99] }));
		const { client, result, rerender } = render({ endedAt: end });
		await settle();
		expect(result.current?.points.at(-1)?.measured).toBe(99);
		kiln.record = { ...cooling, cooling: null };
		await readState(client, running4);
		rerender({});
		await settle();
		kiln.record = coolingWith({ samples: [88] });
		rerender({ endedAt: cooling.started_at + 545 });
		await settle();
		expect(result.current?.points.at(-1)?.measured).toBe(88);
	});

	it("separates two ends when the resume was missed", async () => {
		const kiln = serve(cooling);
		const { points, rerender } = render({ endedAt: cooling.started_at + 545 });
		await settle();
		expect(points()).toBe(16);
		kiln.record = { ...coolingWith({ samples: [88] }), ended_at: end + 5 };
		rerender({ endedAt: end + 5 });
		await settle();
		expect(points()).toBe(11);
		expect(kiln.requests).toEqual([since(0), since(0)]);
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
		second.rerender({ endedAt: end });
		await settle();
		expect(second.points()).toBe(16);
		expect(kiln.requests).toEqual([since(0), since(1)]);
		second.unmount();
		await settle(3_600_000);
		const third = render({ connected: false, endedAt: end }, first.client);
		expect(third.points()).toBe(16);
	});

	it("reads under StrictMode, which mounts twice", async () => {
		serve(cooling);
		const { points } = render({ endedAt: end }, undefined, true);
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
		const { points, rerender } = render({ endedAt: end });
		await settle();
		vi.stubGlobal("fetch", async () =>
			Response.json(firingNone, { status: 404 })
		);
		rerender({ endedAt: end, updatedAt: TOP_UP_GAP + 1 });
		await settle();
		expect(points()).toBe(16);
	});

	it("stops trying when a later page keeps answering HTTP 500", async () => {
		const requests: string[] = [];
		vi.stubGlobal("fetch", (url: string) => {
			requests.push(url);
			return Promise.resolve(
				url === since(0)
					? Response.json({ ...cooling, more: true })
					: new Response(null, { status: 500 })
			);
		});
		const { points, rerender } = render();
		await settle(600_000);
		rerender({ updatedAt: 5000 });
		await settle(600_000);
		expect(points()).toBeUndefined();
		expect(requests).toEqual([0, 16, 0, 16, 0, 16].map(since));
	});

	it("keeps its line until every page of a top-up is in", async () => {
		const kiln = serve({ ...cooling, cooling: null }, 4);
		const { points, rerender } = render();
		await settle();
		expect(points()).toBe(10);
		kiln.record = { ...cooling, id: cooling.id + 1 };
		rerender({ updatedAt: TOP_UP_GAP + 1 });
		await settle();
		expect(points()).toBe(10);
	});

	it("cancels an unfinished read for a stop, then reads again", async () => {
		const pages: { signal: AbortSignal; url: string }[] = [];
		const stop = Promise.withResolvers<Response>();
		const kiln = serve(cooling, 4);
		const answer = fetch;
		vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
			if (url.endsWith("/cancel")) {
				return stop.promise;
			}
			const page = init.signal as AbortSignal;
			pages.push({ signal: page, url });
			// The second request is never answered.
			return pages.length === 2
				? new Promise(() => undefined)
				: answer(url, init);
		});
		const { client, points, rerender } = render({ endedAt: end });
		const wrapper = ({ children }: { children: ReactNode }) =>
			createElement(QueryClientProvider, { client }, children);
		const cancel = renderHook(() => useCancelFiring(), { wrapper });
		await settle();
		expect(pages.map(({ url }) => url)).toEqual([since(0), since(4)]);
		expect(pages[1]?.signal.aborted).toBe(false);

		act(() => cancel.result.current.mutate(undefined));
		await settle();
		expect(pages[1]?.signal.aborted).toBe(true);
		// Not even a gap in the readings starts a read while the stop is pending.
		rerender({ endedAt: end, updatedAt: TOP_UP_GAP + 1 });
		await settle(60_000);
		expect(pages).toHaveLength(2);
		expect(points()).toBeUndefined();

		stop.resolve(Response.json({ status: "ok" }));
		await settle(10);
		expect(points()).toBe(16);
		expect(kiln.requests).toEqual([0, 0, 4, 8, 12].map(since));
	});

	it("skips the record when the firing id is zero", async () => {
		const kiln = serve(cooling);
		render({ firing: { ...cooling, id: 0 } });
		await settle();
		expect(kiln.requests).toEqual([]);
	});

	it("reads again after a stop that failed while disconnected", async () => {
		const pages: { signal: AbortSignal; url: string }[] = [];
		serve(cooling, 4);
		const answer = fetch;
		vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
			if (url.endsWith("/cancel")) {
				return Promise.resolve(new Response(null, { status: 503 }));
			}
			pages.push({ signal: init.signal as AbortSignal, url });
			// The second request is never answered.
			return pages.length === 2
				? new Promise(() => undefined)
				: answer(url, init);
		});
		const { client, points, rerender } = render({ endedAt: end });
		const wrapper = ({ children }: { children: ReactNode }) =>
			createElement(QueryClientProvider, { client }, children);
		const cancel = renderHook(() => useCancelFiring(), { wrapper });
		await settle();
		expect(pages).toHaveLength(2);

		rerender({ connected: false, endedAt: end });
		act(() => cancel.result.current.mutate(undefined));
		await settle(10);
		expect(cancel.result.current.isError).toBe(true);
		expect(pages[1]?.signal.aborted).toBe(true);
		// Not while disconnected.
		expect(pages).toHaveLength(2);

		// The same firing, and too short a gap to read again on its own.
		rerender({ endedAt: end, updatedAt: 15_000 });
		await settle();
		expect(points()).toBe(16);
		expect(pages.slice(2).map(({ url }) => url)).toEqual(
			[0, 4, 8, 12].map(since)
		);
	});

	/** Readings every 5 s for `ms` from `from`, as Status polls. */
	async function poll(
		rerender: (props: Props) => void,
		props: Props,
		from: number,
		ms: number
	) {
		for (let at = from + 5000; at <= from + ms; at += 5000) {
			rerender({ ...props, updatedAt: at });
			// biome-ignore lint/performance/noAwaitInLoops: each poll follows the last
			await settle(5000);
		}
	}

	it("tops up every 2 minutes while the kiln cools", async () => {
		const kiln = serve(coolingWith({ samples: [100, 97] }));
		const props = { recording: true, endedAt: end };
		const { latest, points, rerender } = render(props);
		await settle();
		const readAt = latest.record?.readAt ?? 0;
		await poll(rerender, props, 0, RECORD_POLL_INTERVAL - 5000);
		expect(kiln.requests).toEqual([since(0)]);
		kiln.record = coolingWith({ samples: [100, 97, 94] });
		await poll(rerender, props, RECORD_POLL_INTERVAL - 5000, 5000);
		expect(kiln.requests).toEqual([since(0), since(12)]);
		expect(points()).toBe(13);
		expect(latest.record?.cooling?.samples).toEqual([100, 97, 94]);
		expect(latest.record?.readAt).toBeGreaterThan(readAt);
		await poll(rerender, props, RECORD_POLL_INTERVAL, RECORD_POLL_INTERVAL);
		expect(kiln.requests).toEqual([0, 12, 13].map(since));
	});

	it("polls a running firing for its new samples", async () => {
		const kiln = serve({ ...running, samples: [20, 21, 22] });
		const props = { firing: running, recording: true };
		const { points, rerender, result } = render(props);
		await settle();
		const line = result.current;
		await poll(rerender, props, 0, RECORD_POLL_INTERVAL - 5000);
		expect(kiln.requests).toEqual([since(0)]);
		// The same line, so the chart has nothing to draw again.
		expect(result.current).toBe(line);
		kiln.record = { ...running, samples: [20, 21, 22, 23, 24] };
		await poll(rerender, props, RECORD_POLL_INTERVAL - 5000, 5000);
		expect(kiln.requests).toEqual([since(0), since(2)]);
		expect(points()).toBe(5);
		// Thinned since: the samples no longer line up, so all of them again.
		kiln.record = { ...running, interval_s: 120, samples: [20, 22, 24, 26] };
		await poll(rerender, props, RECORD_POLL_INTERVAL, RECORD_POLL_INTERVAL);
		expect(kiln.requests).toEqual([0, 2, 4, 0].map(since));
		expect(result.current?.points.at(-1)).toEqual({
			seconds: 360,
			measured: 26,
		});
	});

	it.each([
		["the kiln adds no samples", { recording: false }],
		["the kiln can't be reached", { connected: false }],
		["the start wasn't timed", { firing: { ...cooling, started_at: 0 } }],
	])("never polls while %s", async (_, change) => {
		const kiln = serve({
			...cooling,
			...("firing" in change && change.firing),
		});
		const props: Props = {
			recording: true,
			endedAt: end,
			...change,
		};
		const { rerender } = render({ ...props, connected: true });
		await settle();
		await poll(rerender, props, 0, 3 * RECORD_POLL_INTERVAL);
		expect(kiln.requests).toEqual([since(0)]);
	});

	const unavailable = () =>
		vi.fn(() => Promise.resolve(new Response(null, { status: 503 })));

	it.each([
		["firing", undefined],
		["cooling", end],
	])("leaves a failed poll while %s to the next one", async (_, endedAt) => {
		serve(cooling);
		const props = { endedAt, recording: true };
		const { points, rerender } = render(props);
		await settle();
		const length = points();
		const read = unavailable();
		vi.stubGlobal("fetch", read);
		await poll(rerender, props, 0, 2 * RECORD_POLL_INTERVAL - 5000);
		expect(read).toHaveBeenCalledTimes(1);
		await poll(rerender, props, 2 * RECORD_POLL_INTERVAL - 5000, 5000);
		expect(read).toHaveBeenCalledTimes(2);
		expect(points()).toBe(length);
	});

	it("still retries the read at the end and the one after a gap", async () => {
		serve({ ...cooling, cooling: null });
		const props: Props = { recording: true };
		const { rerender } = render(props);
		await settle();
		const read = unavailable();
		vi.stubGlobal("fetch", read);
		await poll(rerender, props, 0, RECORD_POLL_INTERVAL);
		expect(read).toHaveBeenCalledTimes(1);
		rerender({ ...props, endedAt: end, updatedAt: RECORD_POLL_INTERVAL });
		await settle(20_000);
		expect(read).toHaveBeenCalledTimes(4);
		rerender({ ...props, endedAt: end, updatedAt: 2 * RECORD_POLL_INTERVAL });
		await settle(20_000);
		expect(read).toHaveBeenCalledTimes(7);
	});

	it("keeps no cooling for a firing that ended during a poll and resumed", async () => {
		const kiln = serve({ ...cooling, cooling: null });
		const props = { recording: true };
		const { latest, points, rerender } = render(props);
		await settle();
		// The firing ended just before the kiln answered, so the reading on the
		// page still says it runs.
		kiln.record = coolingWith({ samples: [99, 98] });
		await poll(rerender, props, 0, RECORD_POLL_INTERVAL);
		expect(kiln.requests).toHaveLength(2);
		expect(latest.record?.cooling).toBeNull();
		expect(latest.record?.summary?.peak_temperature).toBeNull();
		expect(points()).toBe(10);

		// The stop couldn't be saved, so it resumed.
		const samples = [...cooling.samples, 101, 102];
		kiln.record = { ...cooling, samples, cooling: null };
		await poll(rerender, props, RECORD_POLL_INTERVAL, RECORD_POLL_INTERVAL);
		expect(latest.record?.cooling).toBeNull();
		expect(latest.record?.line?.coolingFrom).toBeUndefined();
		expect(points()).toBe(12);

		// It ends again, and the read after that has all of the cooling.
		const again = { started_after_s: 670, samples: [102, 97, 92] };
		kiln.record = {
			...coolingWith(again),
			ended_at: cooling.started_at + 670,
			samples,
		};
		rerender({
			...props,
			endedAt: cooling.started_at + 670,
			updatedAt: 2 * RECORD_POLL_INTERVAL,
		});
		await settle();
		expect(latest.record?.cooling).toEqual({ ...again, interval_s: 120 });
		expect(points()).toBe(15);
	});

	it("doesn't ask again for a record it never got", async () => {
		const read = vi.fn(async () => Response.json(firingNone, { status: 404 }));
		vi.stubGlobal("fetch", read);
		const props = { recording: true, endedAt: end };
		const { rerender } = render(props);
		await poll(rerender, props, 0, 3 * RECORD_POLL_INTERVAL);
		expect(read).toHaveBeenCalledTimes(1);
	});

	it("keeps its samples and their age when a refresh fails, then tries again", async () => {
		serve(cooling);
		const props = { recording: true, endedAt: end };
		const { latest, points, rerender } = render(props);
		await settle();
		const readAt = latest.record?.readAt;
		const read = vi.fn(async () => Response.json(firingNone, { status: 404 }));
		vi.stubGlobal("fetch", read);
		await poll(rerender, props, 0, COOLING_STALE);
		expect(read).toHaveBeenCalledTimes(2);
		expect(points()).toBe(16);
		expect(latest.record?.readAt).toBe(readAt);
	});

	it("lets a refresh slower than 2 minutes finish", async () => {
		serve(cooling, 1);
		const props = { recording: true, endedAt: end };
		const { points, rerender } = render(props);
		await settle(100);
		expect(points()).toBe(16);
		// 20 more samples, at 9 s a page.
		const longer = coolingWith({ samples: new Array(26).fill(90) });
		const kiln = serve(longer, 1);
		const answer = fetch;
		vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
			await new Promise((resolve) => setTimeout(resolve, 9000));
			init.signal?.throwIfAborted();
			return answer(url, init);
		});
		await poll(rerender, props, 0, RECORD_POLL_INTERVAL + 200_000);
		expect(points()).toBe(36);
		expect(kiln.requests[0]).toBe(since(16));
		expect(new Set(kiln.requests).size).toBe(kiln.requests.length);
	});

	it("retries a needed read that fails after a skipped refresh", async () => {
		serve({ ...cooling, cooling: null });
		const { points, rerender } = render({ recording: true });
		await settle();
		expect(points()).toBe(10);
		const slow = Promise.withResolvers<Response>();
		const read = unavailable();
		read.mockImplementationOnce(() => slow.promise);
		vi.stubGlobal("fetch", read);
		const props = { recording: true, endedAt: end };
		rerender(props);
		await settle();
		// Past the refresh due at 2 minutes: the read at the end is still out.
		await poll(rerender, props, 0, RECORD_POLL_INTERVAL + 5000);
		expect(read).toHaveBeenCalledTimes(1);
		slow.resolve(new Response(null, { status: 503 }));
		await settle(20_000);
		expect(read).toHaveBeenCalledTimes(3);
		expect(points()).toBeUndefined();
	});

	it("cancels a refresh for a firing action, then reads again", async () => {
		serve(cooling);
		const props = { recording: true, endedAt: end };
		const { client, rerender } = render(props);
		await settle();
		const pages: AbortSignal[] = [];
		const stop = Promise.withResolvers<Response>();
		vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
			if (url.endsWith("/cancel")) {
				return stop.promise;
			}
			pages.push(init.signal as AbortSignal);
			return new Promise(() => undefined);
		});
		await poll(rerender, props, 0, RECORD_POLL_INTERVAL);
		expect(pages).toHaveLength(1);
		const wrapper = ({ children }: { children: ReactNode }) =>
			createElement(QueryClientProvider, { client }, children);
		const cancel = renderHook(() => useCancelFiring(), { wrapper });
		act(() => cancel.result.current.mutate(undefined));
		await settle();
		expect(pages[0]?.aborted).toBe(true);
		await poll(
			rerender,
			props,
			RECORD_POLL_INTERVAL,
			RECORD_POLL_INTERVAL + 5000
		);
		expect(pages).toHaveLength(1);
		stop.resolve(Response.json({ status: "ok" }));
		await settle(10);
		expect(pages).toHaveLength(2);
	});

	it("dates the ended record by its own read, not the running firing's", async () => {
		const kiln = serve({ ...cooling, ...notEnded });
		const { latest, rerender } = render();
		await settle();
		const readAt = latest.record?.readAt ?? 0;
		await settle(COOLING_STALE);
		kiln.record = cooling;
		rerender({ endedAt: end, updatedAt: COOLING_STALE });
		expect(latest.record?.readAt).toBe(0);
		await settle();
		expect(latest.record?.readAt).toBeGreaterThanOrEqual(
			readAt + COOLING_STALE
		);
	});

	it("tops up from the newest timed copy with the id, if it's this firing's", async () => {
		const kiln = serve({ ...cooling, ...notEnded, samples: [20, 21, 22] });
		const { client, points, rerender } = render();
		await settle(1000);
		// A later firing with the same id, whose copy is the newest.
		const later = { ...cooling, started_at: cooling.started_at + 9000 };
		kiln.record = { ...later, ...notEnded };
		rerender({ firing: later });
		await settle(1000);
		expect(client.getQueryCache().getAll()).toHaveLength(2);
		kiln.requests.length = 0;
		kiln.record = later;
		rerender({ firing: later, endedAt: end });
		await settle();
		expect(kiln.requests).toEqual([since(9)]);
		// The kiln now reports the first one's end, which the copy doesn't match.
		kiln.requests.length = 0;
		kiln.record = { ...cooling, ended_at: end + 1 };
		rerender({ endedAt: end + 1 });
		expect(points()).toBeUndefined();
		await settle();
		expect(kiln.requests).toEqual([since(9), since(0)]);
		expect(points()).toBe(16);
	});

	const untimedEnd = { ...cooling, started_at: 0, ended_at: 0 };

	it.each([
		["running", running4, {}],
		["awaiting review", reviewing4, { none: true }],
	])(
		"clears every end of an id once it's %s, but no other id's",
		async (_, state, between) => {
			const kiln = serve(cooling);
			const { client, points, rerender } = render({ endedAt: end });
			await settle();
			kiln.record = { ...cooling, ended_at: end + 5 };
			rerender({ endedAt: end + 5 });
			await settle();
			const other = { ...cooling, id: cooling.id + 1 };
			kiln.record = other;
			rerender({ endedAt: end, firing: other });
			await settle();
			const ends = () =>
				client
					.getQueriesData<FiringRecord>({ queryKey: firingRecordKey })
					.flatMap(([, record]) =>
						record ? [[record.id, record.ended_at]] : []
					);
			expect(ends()).toEqual([
				[cooling.id, end],
				[cooling.id, end + 5],
				[other.id, end],
			]);
			await readState(client, state);
			expect(ends()).toEqual([[other.id, end]]);
			// The next end has the same identity, but is read again.
			kiln.record = { ...cooling, ...notEnded };
			rerender(between);
			await settle();
			kiln.record = { ...cooling, samples: [1], cooling: null };
			rerender({ endedAt: end });
			expect(points()).toBeUndefined();
		}
	);

	it("keeps every end while another firing runs or the kiln is idle", async () => {
		serve(cooling);
		const { client, points } = render({ endedAt: end });
		await settle();
		await readState(client, KilnState.parse({ ...heating, id: 5 }));
		await readState(client, KilnState.parse(idle));
		await readState(client, KilnState.parse(lastCooling));
		expect(points()).toBe(16);
		expect(
			client.getQueryCache().find({
				queryKey: [...firingRecordKey, "ended", cooling.id, end, "completed"],
			})
		).toBeDefined();
	});

	it("drops an untimed end's record when the readings start a new run", async () => {
		const kiln = serve(untimedEnd);
		const props = { endedAt: 0, firing: untimedEnd };
		const { latest, points, rerender } = render({ ...props, unbrokenSince: 1 });
		await settle();
		rerender({ ...props, unbrokenSince: 1, updatedAt: 5000 });
		await settle();
		expect(points()).toBe(16);
		expect(kiln.requests).toHaveLength(1);
		vi.stubGlobal("fetch", async () =>
			Response.json(firingNone, { status: 404 })
		);
		rerender({ ...props, unbrokenSince: 15_001, updatedAt: 15_001 });
		expect(points()).toBeUndefined();
		expect(latest.record?.summary).toBeUndefined();
		await settle();
		expect(points()).toBeUndefined();
		expect(latest.record?.retry).toBeDefined();
	});

	it("keeps a timed end's record when the readings start a new run", async () => {
		const kiln = serve(cooling);
		const { points, rerender } = render({ endedAt: end, unbrokenSince: 1 });
		await settle();
		rerender({ endedAt: end, unbrokenSince: 15_001, updatedAt: 15_001 });
		expect(points()).toBe(16);
		await settle();
		expect(kiln.requests).toHaveLength(1);
	});

	it("offers a retry again after one that fails", async () => {
		const read = vi.fn(async () => Response.json(firingNone, { status: 404 }));
		vi.stubGlobal("fetch", read);
		const { latest } = render({ endedAt: end });
		expect(latest.record?.loading).toBe(true);
		await settle();
		expect(latest.record?.loading).toBe(false);
		act(() => latest.record?.retry?.());
		await settle();
		expect(read).toHaveBeenCalledTimes(2);
		expect(latest.record?.loading).toBe(false);
		expect(latest.record?.retry).toBeDefined();
	});

	it("forgets an untimed firing's record when unmounted", async () => {
		const untimed = untimedEnd;
		serve(untimed);
		const first = render({ endedAt: 0, firing: untimed });
		await settle();
		expect(first.points()).toBe(16);
		first.unmount();
		await settle(1);
		const second = render(
			{ connected: false, endedAt: 0, firing: untimed },
			first.client
		);
		expect(second.points()).toBeUndefined();
	});
});
