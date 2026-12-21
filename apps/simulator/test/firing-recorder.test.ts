// The firing recorder on its own, with a Map as the flash. Nothing here uses
// SimulatedKiln, so each case can be a C++ TEST_CASE of the same name.
import { FIRING_RECORD_LIMITS } from "@esphome-kiln-controller/contract";
import { describe, expect, it, test, vi } from "vitest";
import type { StoredFiring, TraceFlash } from "../src/firing-recorder";
import { FiringRecorder, toTenths } from "../src/firing-recorder";

const NOW = 1_797_600_000;
const READY = 50;
const MINUTE = 60;
const HOUR = 3600;
const DAY = 24 * HOUR;

// A clock around the recorder: service() once a second, then time moves on.
class Rig {
	readonly flash: TraceFlash = new Map();
	readonly #writes = vi.spyOn(this.flash, "set");
	readonly #erases = vi.spyOn(this.flash, "delete");
	readonly warnings: string[] = [];
	recorder = this.#recorder();
	uptime = 1000;
	now = NOW;
	synced: boolean;
	// the reading at `uptime`
	read: (uptime: number) => number;

	constructor({ synced = true } = {}) {
		this.synced = synced;
		this.read = () => 500;
	}

	// slots erased, in order
	get erased(): number[] {
		return this.#erases.mock.calls
			.filter((_, i) => this.#erases.mock.results[i]?.value)
			.map(([slot]) => slot);
	}
	get operations(): number {
		return this.#writes.mock.calls.length + this.erased.length;
	}
	#recorder(): FiringRecorder {
		return new FiringRecorder(this.flash, READY, (message) =>
			this.warnings.push(message)
		);
	}
	get reading(): number {
		return this.read(this.uptime);
	}
	begin(id = 1, options?: { persist?: boolean }): void {
		this.recorder.begin(id, this.uptime, this.reading, options);
	}
	end(): void {
		this.recorder.end(this.uptime, this.reading);
	}
	run(seconds: number): void {
		for (let i = 0; i < seconds; i += 1) {
			this.recorder.service(
				this.uptime,
				this.synced ? this.now : 0,
				this.reading
			);
			this.uptime += 1;
			this.now += 1;
		}
	}
	// RAM is lost and uptime starts again
	powerCut(seconds: number, firing: StoredFiring): void {
		this.now += seconds;
		this.uptime = 0;
		this.recorder = this.#recorder();
		this.recorder.load(firing);
	}
	samples(id = 1): (number | null)[] {
		return this.recorder.trace(id).samples;
	}
	cooling(id = 1) {
		return this.recorder.trace(id).cooling;
	}
}

const nulls = (length: number) => Array.from({ length }, (): null => null);
const count = (length: number, from = 0, step = 1) =>
	Array.from({ length }, (_, i) => from + i * step);

describe("sampling", () => {
	it("samples the firing every 60 s from its start", () => {
		const rig = new Rig();
		rig.read = (uptime) => uptime - 1000;
		rig.begin();
		expect(rig.samples()).toEqual([0]);
		rig.run(60);
		expect(rig.samples()).toEqual([0]);
		rig.run(1);
		expect(rig.samples()).toEqual([0, 60]);
		rig.run(120);
		expect(rig.recorder.trace(1)).toEqual({
			interval: 60,
			samples: [0, 60, 120, 180],
			cooling: null,
		});
	});

	it("rounds to tenths as a 32-bit float", () => {
		expect(toTenths(28.330_833)).toBe(283);
		expect(toTenths(21)).toBe(210);
		// 0.05 × 10 is exactly 0.5 as a float: halves round away from zero
		expect(toTenths(0.05)).toBe(1);
		expect(toTenths(-0.05)).toBe(-1);
		// 0.35 as a float times 10 is 3.4999999 in doubles, but 3.5 in floats
		expect(toTenths(0.35)).toBe(4);
		expect(toTenths(-0.01)).toBe(0);
		expect(toTenths(9999)).toBe(32_767);
		expect(toTenths(-9999)).toBe(-32_767);
	});

	it("records no reading as null", () => {
		const rig = new Rig();
		rig.read = (uptime) => {
			if (uptime === 1060) {
				return Number.NaN;
			}
			return uptime === 1120 ? Number.POSITIVE_INFINITY : 21.04;
		};
		rig.begin();
		rig.run(181);
		expect(rig.samples()).toEqual([21, null, null, 21]);
	});

	it("records samples missed by a late tick as null", () => {
		const rig = new Rig();
		rig.begin();
		rig.run(1);
		rig.uptime += 200;
		rig.run(1);
		expect(rig.samples()).toEqual([500, null, null, 500]);
	});

	it("keeps the even samples at twice the interval when full", () => {
		const rig = new Rig();
		rig.read = (uptime) => (uptime - 1000) / 60;
		rig.begin();
		const { samples: max } = FIRING_RECORD_LIMITS.firing;
		rig.run((max - 1) * MINUTE + 1);
		expect(rig.recorder.trace(1)).toMatchObject({
			interval: 60,
			samples: count(max),
		});
		// the next is due 60 s later, and lands on the new interval
		rig.run(MINUTE);
		expect(rig.recorder.trace(1)).toMatchObject({
			interval: 120,
			samples: count(max / 2 + 1, 0, 2),
		});
		rig.run(2 * MINUTE);
		expect(rig.samples().at(-1)).toBe(max + 2);
	});
});

describe("since", () => {
	it("leaves out that many samples through the firing and then the cooling", () => {
		const rig = new Rig();
		rig.read = (uptime) => 100 + (uptime - 1000) / 60;
		rig.begin();
		rig.run(150);
		rig.end();
		rig.run(241);
		const tail = (since: number) => {
			const { samples, cooling } = rig.recorder.trace(1, since);
			return [samples, cooling?.samples];
		};
		expect(tail(0)).toEqual([
			[100, 101, 102],
			[102.5, 104.5, 106.5],
		]);
		expect(tail(2)).toEqual([[102], [102.5, 104.5, 106.5]]);
		expect(tail(3)).toEqual([[], [102.5, 104.5, 106.5]]);
		expect(tail(4)).toEqual([[], [104.5, 106.5]]);
		expect(tail(6)).toEqual([[], []]);
		expect(tail(1000)).toEqual([[], []]);
		expect(rig.recorder.trace(1, 1000).cooling?.startedAfter).toBe(150);
	});

	it("serves nothing for a firing it doesn't hold", () => {
		const rig = new Rig();
		rig.begin(2);
		const empty = { interval: 60, samples: [], cooling: null };
		expect(rig.recorder.trace(1)).toEqual(empty);
		expect(rig.recorder.trace(0)).toEqual(empty);
	});
});

describe("cooling", () => {
	it("samples every 120 s from the firing's end", () => {
		const rig = new Rig();
		rig.begin();
		rig.run(90);
		rig.end();
		rig.run(241);
		expect(rig.samples()).toEqual([500, 500]);
		expect(rig.cooling()).toEqual({
			startedAfter: 90,
			interval: 120,
			samples: [500, 500, 500],
		});
	});

	it("stops after the first sample at or below ready_temperature", () => {
		const rig = new Rig();
		rig.begin();
		rig.run(10);
		rig.read = (uptime) => (uptime < 1250 ? 50.1 : 50);
		rig.end();
		rig.run(HOUR);
		expect(rig.cooling()?.samples).toEqual([50.1, 50.1, 50]);
	});

	it("takes one sample when the kiln is already cool", () => {
		const rig = new Rig();
		rig.read = () => 20;
		rig.begin();
		rig.end();
		rig.run(HOUR);
		expect(rig.cooling()).toMatchObject({ startedAfter: 0, samples: [20] });
	});

	it("doesn't stop on a missing reading", () => {
		const rig = new Rig();
		rig.begin();
		rig.read = () => Number.NaN;
		rig.end();
		rig.run(241);
		expect(rig.cooling()?.samples).toEqual([null, null, null]);
	});

	it("stops after 24 hours", () => {
		const rig = new Rig();
		rig.begin();
		rig.end();
		rig.run(DAY + HOUR);
		expect(rig.cooling()?.samples).toHaveLength(
			FIRING_RECORD_LIMITS.cooling.samples
		);
	});
});

describe("a new start", () => {
	it("clears the old trace and stops its cooling", () => {
		const rig = new Rig();
		rig.begin();
		rig.run(10);
		rig.end();
		rig.run(HOUR);
		rig.read = () => 80;
		rig.begin(2);
		rig.run(61);
		expect(rig.recorder.trace(2)).toEqual({
			interval: 60,
			samples: [80, 80],
			cooling: null,
		});
		expect(rig.samples(1)).toEqual([]);
	});

	it("erases the old chunks from the highest slot down and never serves them", () => {
		const rig = new Rig();
		rig.begin();
		rig.run(2 * HOUR);
		rig.end();
		rig.run(HOUR);
		expect([...rig.flash.keys()]).toEqual([...count(8), ...count(5, 240)]);
		rig.begin(2);
		// cut before the sweep is done: the old chunks left are not firing 2's
		rig.run(3);
		expect(rig.erased).toEqual([244, 243, 242]);
		rig.powerCut(60, { id: 2, startedAt: rig.now });
		expect(rig.samples(2)).toEqual([]);
		// and the sweep carries on after the reset
		rig.run(20);
		expect(rig.flash.size).toBe(0);
	});

	it("skips slots the new firing has reused while erasing", () => {
		const rig = new Rig();
		rig.begin();
		rig.run(80 * HOUR);
		const old = rig.flash.size;
		rig.begin(2);
		// stopped within the sweep, so slot 0 is written before it gets there
		rig.run(5);
		rig.end();
		rig.run(400);
		expect(rig.erased).toHaveLength(old - 1);
		expect(rig.erased).not.toContain(0);
		expect([...rig.flash.values()].map(({ id }) => id)).toEqual([2]);
	});
});

describe("flash", () => {
	it("writes nothing from begin, resume, end or discard", () => {
		const rig = new Rig();
		rig.begin();
		rig.run(20 * MINUTE);
		const before = rig.operations;
		rig.end();
		rig.powerCut(60, { id: 1, startedAt: NOW });
		rig.recorder.resume(rig.uptime, rig.now, NOW, rig.now - 60);
		rig.powerCut(60, { id: 1, startedAt: NOW });
		rig.recorder.discard();
		rig.begin(2);
		expect(rig.operations).toBe(before);
	});

	it("does at most one operation per service call", () => {
		const rig = new Rig();
		const runCounting = (seconds: number) => {
			let most = 0;
			for (let i = 0; i < seconds; i += 1) {
				const before = rig.operations;
				rig.run(1);
				most = Math.max(most, rig.operations - before);
			}
			return most;
		};
		rig.begin();
		expect(runCounting(31 * HOUR)).toBe(1);
		rig.end();
		expect(runCounting(2 * HOUR)).toBe(1);
		rig.begin(2);
		expect(runCounting(HOUR)).toBe(1);
	});

	it("writes nothing for a firing whose record wasn't saved", () => {
		const rig = new Rig();
		rig.begin(1, { persist: false });
		rig.run(HOUR);
		rig.end();
		rig.run(HOUR);
		expect(rig.operations).toBe(0);
		expect(rig.samples()).toHaveLength(60);
		expect(rig.cooling()?.samples).toHaveLength(30);
	});

	it("keeps recording in RAM once the slots run out, and says so once", () => {
		const rig = new Rig();
		rig.begin();
		rig.run(5 * DAY);
		expect(rig.warnings).toEqual([]);
		expect(rig.flash.size).toBe(240);
		rig.run(2 * DAY);
		expect(rig.warnings).toHaveLength(1);
		expect(rig.flash.size).toBe(240);
		const { interval, samples } = rig.recorder.trace(1);
		expect(samples).toHaveLength((7 * DAY) / interval);
		expect(samples).not.toContain(null);
	});
});

describe("a power cut while firing", () => {
	it("loses only the samples not yet written", () => {
		const rig = new Rig();
		rig.read = (uptime) => uptime;
		rig.begin();
		rig.run(40 * MINUTE);
		const before = rig.samples();
		expect(before).toHaveLength(40);
		rig.powerCut(60, { id: 1, startedAt: NOW });
		expect(rig.recorder.trace(1)).toEqual({
			interval: 60,
			samples: before.slice(0, 30),
			cooling: null,
		});
		// nothing is sampled until it's resumed
		rig.run(HOUR);
		expect(rig.samples()).toHaveLength(30);
	});

	it("fills the gap with nulls and carries on when resumed", () => {
		const rig = new Rig();
		rig.begin();
		// 21 samples, 15 of them written
		rig.run(20 * MINUTE + 1);
		rig.powerCut(299, { id: 1, startedAt: NOW });
		rig.run(30);
		// 25 min 30 s after the start
		rig.recorder.resume(rig.uptime, rig.now, NOW, NOW + 20 * MINUTE);
		expect(rig.samples()).toEqual([...count(15, 500, 0), ...nulls(11)]);
		rig.run(30);
		expect(rig.samples()).toHaveLength(26);
		rig.run(1);
		expect(rig.samples().slice(26)).toEqual([500]);
		rig.run(14 * MINUTE);
		// the nulls aren't written, and a second cut still reads them as null
		expect([...rig.flash.values()].map(({ offset }) => offset)).toEqual([
			0, 26,
		]);
		const before = rig.samples();
		rig.powerCut(60, { id: 1, startedAt: NOW });
		expect(rig.samples()).toEqual(before);
	});

	it("resumes from the last sample plus the outage when the start wasn't timed", () => {
		const rig = new Rig();
		rig.begin();
		rig.run(20 * MINUTE);
		const savedAt = rig.now;
		rig.powerCut(300, { id: 1, startedAt: 0 });
		rig.recorder.resume(rig.uptime, rig.now, 0, savedAt);
		rig.run(1);
		// the last written sample is at 14 min, so this one is at 19 min
		expect(rig.samples()).toEqual([...count(15, 500, 0), ...nulls(4), 500]);
	});

	it("never goes back over recorded samples when the clock was set back", () => {
		const rig = new Rig();
		rig.begin();
		rig.run(20 * MINUTE);
		rig.powerCut(0, { id: 1, startedAt: NOW });
		rig.recorder.resume(rig.uptime, NOW + 60, NOW, NOW + 30);
		rig.run(MINUTE);
		expect(rig.samples()).toHaveLength(15);
		rig.run(1);
		expect(rig.samples()).toHaveLength(16);
	});

	it("rebuilds a thinned trace at the coarsest interval", () => {
		const rig = new Rig();
		rig.read = (uptime) => (uptime - 1000) / 60;
		rig.begin();
		rig.run(31 * HOUR);
		const before = rig.recorder.trace(1);
		expect(before.interval).toBe(120);
		rig.powerCut(60, { id: 1, startedAt: NOW });
		const after = rig.recorder.trace(1);
		expect(after.interval).toBe(120);
		expect(after.samples).toEqual(
			before.samples.slice(0, after.samples.length)
		);
		expect(after.samples).toHaveLength(930);
	});

	it("writes the part chunk of a full trace before thinning it", () => {
		const rig = new Rig();
		rig.read = (uptime) => (uptime % 1000) / 10;
		rig.begin();
		rig.run(20 * MINUTE);
		rig.powerCut(5 * MINUTE + 30, { id: 1, startedAt: NOW });
		// chunks now start at sample 26, so the last before thinning is short
		rig.recorder.resume(rig.uptime, rig.now, NOW, rig.now);
		rig.run(1799 * MINUTE + 31 - (25 * MINUTE + 30));
		expect(rig.samples()).toHaveLength(1800);
		const before = rig.samples();
		rig.powerCut(0, { id: 1, startedAt: NOW });
		expect(rig.samples()).toEqual(before);
	});

	it("thins while filling a gap past a full trace", () => {
		const rig = new Rig();
		rig.begin();
		rig.run(1799 * MINUTE + 1);
		rig.powerCut(10 * MINUTE, { id: 1, startedAt: NOW });
		expect(rig.samples()).toHaveLength(1800);
		rig.recorder.resume(rig.uptime, rig.now, NOW, rig.now);
		expect(rig.recorder.trace(1)).toEqual({
			interval: 120,
			samples: [...count(900, 500, 0), ...nulls(5)],
			cooling: null,
		});
	});

	it("reads a missing chunk as null", () => {
		const rig = new Rig();
		rig.begin();
		rig.run(45 * MINUTE);
		rig.flash.delete(1);
		rig.powerCut(60, { id: 1, startedAt: NOW });
		expect(rig.samples()).toEqual([
			...count(15, 500, 0),
			...nulls(15),
			...count(15, 500, 0),
		]);
	});

	it("is forgotten when the firing is discarded", () => {
		const rig = new Rig();
		rig.begin();
		rig.run(20 * MINUTE);
		rig.powerCut(60, { id: 1, startedAt: NOW });
		rig.recorder.discard();
		rig.run(HOUR);
		expect(rig.recorder.trace(1)).toEqual({
			interval: 60,
			samples: [],
			cooling: null,
		});
	});
});

describe("a power cut while cooling", () => {
	// 10 min of firing, then 13 min of cooling: 7 cooling samples, 6 written
	function cooled(synced = true) {
		const rig = new Rig({ synced });
		rig.begin();
		rig.run(10 * MINUTE);
		rig.end();
		const ended = rig.now;
		rig.run(13 * MINUTE);
		return { rig, ended };
	}

	it("keeps the whole firing and carries on cooling once the clock syncs", () => {
		const { rig, ended } = cooled();
		rig.synced = false;
		rig.powerCut(5 * MINUTE, { id: 1, startedAt: NOW, endedAt: ended });
		rig.run(30);
		expect(rig.samples()).toEqual(count(10, 500, 0));
		expect(rig.cooling()).toEqual({
			startedAfter: 600,
			interval: 120,
			samples: count(6, 500, 0),
		});
		rig.synced = true;
		// 18 min 30 s after the end
		rig.run(1);
		expect(rig.cooling()?.samples).toEqual([...count(6, 500, 0), ...nulls(4)]);
		rig.run(90);
		expect(rig.cooling()?.samples.slice(10)).toEqual([500]);
	});

	it("stays as recorded when the end wasn't timed", () => {
		const { rig } = cooled(false);
		rig.synced = true;
		rig.powerCut(MINUTE, { id: 1, startedAt: 0, endedAt: 0 });
		rig.run(HOUR);
		expect(rig.cooling()).toEqual({
			startedAfter: 600,
			interval: 120,
			samples: count(6, 500, 0),
		});
	});

	it("doesn't carry on once the kiln had cooled", () => {
		const rig = new Rig();
		rig.begin();
		rig.run(10);
		rig.read = () => 40;
		rig.end();
		const ended = rig.now;
		rig.run(2);
		rig.powerCut(MINUTE, { id: 1, startedAt: NOW, endedAt: ended });
		rig.run(HOUR);
		expect(rig.cooling()?.samples).toEqual([40]);
	});

	it("doesn't carry on after 24 hours", () => {
		const { rig, ended } = cooled();
		rig.powerCut(DAY, { id: 1, startedAt: NOW, endedAt: ended });
		rig.run(HOUR);
		expect(rig.cooling()?.samples).toHaveLength(6);
	});

	it("works out when the firing ended if no chunk says", () => {
		const rig = new Rig();
		rig.begin();
		rig.run(20 * MINUTE);
		rig.end();
		// cut before the last part chunk is written
		rig.powerCut(0, { id: 1, startedAt: NOW, endedAt: rig.now });
		expect(rig.samples()).toEqual([...count(15, 500, 0), ...nulls(5)]);
		expect(rig.cooling()).toMatchObject({ startedAfter: 1200, samples: [] });
		rig.run(1);
		expect(rig.cooling()?.samples).toEqual([500]);
		rig.powerCut(0, { id: 1, startedAt: 0, endedAt: 0 });
		expect(rig.cooling()).toBeNull();
	});
});

test("records a whole firing and its cooling without a synced clock", () => {
	const rig = new Rig({ synced: false });
	rig.begin();
	rig.run(5 * MINUTE);
	rig.end();
	rig.run(5 * MINUTE);
	expect(rig.recorder.trace(1)).toEqual({
		interval: 60,
		samples: count(5, 500, 0),
		cooling: { startedAfter: 300, interval: 120, samples: [500, 500, 500] },
	});
});
