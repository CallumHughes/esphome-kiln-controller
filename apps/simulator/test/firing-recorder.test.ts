// The firing recorder on its own, with a Map as the flash. Nothing here uses
// SimulatedKiln, so each case can be a C++ TEST_CASE of the same name.
import { FIRING_RECORD_LIMITS } from "@esphome-kiln-controller/contract";
import { describe, expect, it, test, vi } from "vitest";
import type {
	FiringTrace,
	StoredFiring,
	TraceFlash,
} from "../src/firing-recorder";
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
	startedAt = 0;
	// what the firing's record holds
	snapshot = "first";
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
		this.startedAt = this.synced ? this.now : 0;
		const { startedAt, snapshot } = this;
		this.recorder.begin(
			{ id, startedAt, snapshot },
			this.uptime,
			this.reading,
			options
		);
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
	powerCut(seconds: number, firing: Omit<StoredFiring, "snapshot">): void {
		this.now += seconds;
		this.uptime = 0;
		this.recorder = this.#recorder();
		this.startedAt = firing.startedAt;
		this.recorder.load({ ...firing, snapshot: this.snapshot });
	}
	// every page, joined as a client would
	trace(id = 1): Omit<FiringTrace, "more"> {
		const { more, ...whole } = this.recorder.trace(id, this.startedAt);
		let remain = more;
		while (remain) {
			const since = whole.samples.length + (whole.cooling?.samples.length ?? 0);
			const page = this.recorder.trace(id, this.startedAt, since);
			whole.samples.push(...page.samples);
			whole.cooling?.samples.push(...(page.cooling?.samples ?? []));
			remain = page.more;
		}
		return whole;
	}
	samples(id = 1): (number | null)[] {
		return this.trace(id).samples;
	}
	cooling(id = 1) {
		return this.trace(id).cooling;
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
		expect(rig.trace()).toEqual({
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
		expect(rig.trace()).toMatchObject({
			interval: 60,
			samples: count(max),
		});
		// the next is due 60 s later, and lands on the new interval
		rig.run(MINUTE);
		expect(rig.trace()).toMatchObject({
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
			const { samples, cooling } = rig.recorder.trace(1, NOW, since);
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
		expect(rig.recorder.trace(1, NOW, 1000).cooling?.startedAfter).toBe(150);
	});

	it("serves nothing for a firing it doesn't hold", () => {
		const rig = new Rig();
		rig.begin(2);
		const empty = { interval: 60, samples: [], cooling: null, more: false };
		expect(rig.recorder.trace(1, NOW)).toEqual(empty);
		expect(rig.recorder.trace(0, NOW)).toEqual(empty);
	});

	it("serves nothing for the same id with a different start", () => {
		const rig = new Rig();
		rig.begin();
		const empty = { interval: 60, samples: [], cooling: null, more: false };
		expect(rig.recorder.trace(1, NOW).samples).toEqual([500]);
		expect(rig.recorder.trace(1, NOW + 1)).toEqual(empty);
		expect(rig.recorder.trace(1, 0)).toEqual(empty);
		rig.run(20 * MINUTE);
		rig.powerCut(60, { id: 1, startedAt: NOW });
		expect(rig.recorder.trace(1, NOW).samples).toHaveLength(15);
		expect(rig.recorder.trace(1, NOW + 1)).toEqual(empty);
	});
});

describe("paging", () => {
	const PAGE = FIRING_RECORD_LIMITS.page.samples;
	const minutes = (uptime: number) => 100 + (uptime - 1000) / 60;

	it("caps a page at 480 samples and says when more remain", () => {
		const rig = new Rig();
		rig.read = minutes;
		rig.begin();
		rig.run((PAGE - 1) * MINUTE + 1);
		const page = (since: number) => rig.recorder.trace(1, NOW, since);
		// exactly a page: nothing remains
		expect(page(0)).toMatchObject({ samples: count(PAGE, 100), more: false });
		rig.run(MINUTE);
		expect(page(0)).toMatchObject({ samples: count(PAGE, 100), more: true });
		expect(page(1)).toMatchObject({ samples: count(PAGE, 101), more: false });
		expect(page(PAGE)).toMatchObject({ samples: [100 + PAGE], more: false });
	});

	it("has no more past the end", () => {
		const rig = new Rig();
		rig.begin();
		rig.run(600 * MINUTE);
		for (const since of [600, 601, 4_294_967_295]) {
			expect(rig.recorder.trace(1, NOW, since)).toMatchObject({
				samples: [],
				more: false,
			});
		}
	});

	it("leaves the cooling empty until the firing's samples are done", () => {
		const rig = new Rig();
		rig.begin();
		rig.run((PAGE - 1) * MINUTE + 1);
		rig.end();
		// the firing fills the page exactly, and the cooling's first remains
		expect(rig.recorder.trace(1, NOW)).toEqual({
			interval: 60,
			samples: count(PAGE, 500, 0),
			cooling: {
				startedAfter: (PAGE - 1) * MINUTE + 1,
				interval: 120,
				samples: [],
			},
			more: true,
		});
		expect(rig.recorder.trace(1, NOW, PAGE)).toMatchObject({
			samples: [],
			cooling: { samples: [500] },
			more: false,
		});
	});

	it("ends the firing and begins the cooling in one page", () => {
		const rig = new Rig();
		rig.read = minutes;
		rig.begin();
		rig.run(500 * MINUTE - 30);
		rig.end();
		rig.run(20 * HOUR);
		const page = rig.recorder.trace(1, NOW, PAGE);
		expect(page.samples).toEqual(count(20, 100 + PAGE));
		expect(page.cooling?.samples).toEqual(count(PAGE - 20, 599.5, 2));
		expect(page.more).toBe(true);
		expect(rig.recorder.trace(1, NOW, 2 * PAGE)).toMatchObject({
			samples: [],
			cooling: { samples: count(600 + 500 - 2 * PAGE, 599.5 + 2 * 460, 2) },
			more: false,
		});
	});

	it("reads the longest record in six pages", () => {
		const rig = new Rig();
		rig.begin();
		rig.run(1799 * MINUTE + 1);
		rig.end();
		rig.run(DAY);
		const pages = [0, 1, 2, 3, 4, 5].map((page) =>
			rig.recorder.trace(1, NOW, page * PAGE)
		);
		expect(
			pages.map(({ samples, cooling, more }) => [
				samples.length,
				cooling?.samples.length,
				more,
			])
		).toEqual([
			[480, 0, true],
			[480, 0, true],
			[480, 0, true],
			[360, 120, true],
			[0, 480, true],
			[0, 120, false],
		]);
	});
});

describe("the end of a firing", () => {
	it("takes the end's reading for a sample due exactly then", () => {
		const rig = new Rig();
		rig.read = (uptime) => uptime;
		rig.begin();
		rig.run(120);
		expect(rig.samples()).toEqual([1000, 1060]);
		rig.end();
		expect(rig.samples()).toEqual([1000, 1060, 1120]);
		expect(rig.cooling()?.samples).toEqual([1120]);
	});

	it("doesn't take that sample twice", () => {
		const rig = new Rig();
		rig.begin();
		rig.run(120);
		// the tick at the end sampled before the end came
		rig.recorder.service(rig.uptime, rig.now, 400);
		rig.end();
		expect(rig.samples()).toEqual([500, 500, 400]);
	});

	it("leaves samples missed before the end null", () => {
		const rig = new Rig();
		rig.begin();
		rig.run(1);
		rig.uptime = 1000 + 150;
		rig.end();
		expect(rig.samples()).toEqual([500, null, null]);

		const exact = new Rig();
		exact.begin();
		exact.run(1);
		exact.uptime = 1000 + 180;
		exact.end();
		expect(exact.samples()).toEqual([500, null, null, 500]);
	});

	it("thins a full trace for a sample due exactly then", () => {
		const rig = new Rig();
		rig.begin();
		rig.run(1800 * MINUTE);
		expect(rig.samples()).toHaveLength(1800);
		rig.end();
		expect(rig.trace()).toMatchObject({
			interval: 120,
			samples: count(901, 500, 0),
		});
	});

	it.each([1199, 1200, 1201, 1259])(
		"keeps the same number of samples after a reset",
		(seconds) => {
			const rig = new Rig();
			rig.begin();
			rig.run(seconds);
			// the last samples are null, so they're never written
			rig.read = () => Number.NaN;
			rig.end();
			const ended = rig.now;
			const before = rig.samples().length;
			expect(before).toBe(Math.floor(seconds / MINUTE) + 1);
			rig.run(1);
			rig.powerCut(0, { id: 1, startedAt: NOW, endedAt: ended });
			expect(rig.samples()).toHaveLength(before);
			// and with the part chunk lost too
			rig.flash.delete(1);
			rig.powerCut(0, { id: 1, startedAt: NOW, endedAt: ended });
			expect(rig.samples()).toHaveLength(before);
		}
	);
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

describe("a late tick at the end of the cooling", () => {
	it("still takes the last sample, and no more", () => {
		const rig = new Rig();
		rig.begin();
		rig.end();
		rig.run(HOUR);
		rig.read = () => 90;
		rig.uptime += 2 * DAY;
		rig.run(HOUR);
		const { samples: max } = FIRING_RECORD_LIMITS.cooling;
		expect(rig.cooling()?.samples).toEqual([
			...count(30, 500, 0),
			...nulls(max - 31),
			90,
		]);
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
		expect(rig.trace(2)).toEqual({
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
		expect([...rig.flash.keys()]).toEqual([...count(9), ...count(5, 240)]);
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
		expect([...rig.flash.values()].map(({ id }) => id)).toEqual([2, 2]);
	});

	it("ignores another firing's chunks under the same id", () => {
		const rig = new Rig();
		rig.read = () => 700;
		rig.begin();
		rig.run(HOUR);
		rig.end();
		rig.run(HOUR);
		// its records were lost, so the next firing is given its id
		rig.snapshot = "second";
		rig.read = () => 25;
		rig.begin();
		rig.run(1);
		const started = rig.startedAt;
		rig.powerCut(MINUTE, { id: 1, startedAt: started });
		expect(rig.samples()).toEqual([]);
		rig.recorder.resume(rig.uptime, rig.now, started, rig.now);
		rig.run(20 * MINUTE);
		rig.end();
		const ended = rig.now;
		rig.run(1);
		rig.powerCut(0, { id: 1, startedAt: started, endedAt: ended });
		expect(rig.samples()).not.toContain(700);
		expect(rig.samples()).toContain(25);
		expect(rig.cooling()?.samples).toEqual([]);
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
		expect(rig.samples()).toHaveLength(61);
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
		const { interval, samples } = rig.trace();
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
		expect(rig.trace()).toEqual({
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
		const before = rig.trace();
		expect(before.interval).toBe(120);
		rig.powerCut(60, { id: 1, startedAt: NOW });
		const after = rig.trace();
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
		expect(rig.trace()).toEqual({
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
		expect(rig.trace()).toEqual({
			interval: 60,
			samples: [],
			cooling: null,
		});
	});
});

describe("a power cut while cooling", () => {
	// 10 min of firing, then 15 min of cooling: 8 cooling samples, 7 written
	function cooled(synced = true) {
		const rig = new Rig({ synced });
		rig.begin();
		rig.run(10 * MINUTE);
		rig.end();
		const ended = rig.now;
		rig.run(15 * MINUTE);
		return { rig, ended };
	}

	it("keeps the whole firing and carries on cooling once the clock syncs", () => {
		const { rig, ended } = cooled();
		rig.synced = false;
		rig.powerCut(5 * MINUTE, { id: 1, startedAt: NOW, endedAt: ended });
		rig.run(30);
		expect(rig.samples()).toEqual(count(11, 500, 0));
		expect(rig.cooling()).toEqual({
			startedAfter: 600,
			interval: 120,
			samples: count(7, 500, 0),
		});
		rig.synced = true;
		// 20 min 30 s after the end
		rig.run(1);
		expect(rig.cooling()?.samples).toEqual([...count(7, 500, 0), ...nulls(4)]);
		rig.run(90);
		expect(rig.cooling()?.samples.slice(11)).toEqual([500]);
	});

	it("stays as recorded when the end wasn't timed", () => {
		const { rig } = cooled(false);
		rig.synced = true;
		rig.powerCut(MINUTE, { id: 1, startedAt: 0, endedAt: 0 });
		rig.run(HOUR);
		expect(rig.cooling()).toEqual({
			startedAfter: 600,
			interval: 120,
			samples: count(7, 500, 0),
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
		expect(rig.cooling()?.samples).toHaveLength(7);
	});

	it("never goes back over the cooling's samples when the clock was set back", () => {
		const { rig, ended } = cooled();
		// the last written sample is at 12 min, and the clock says 1 min
		rig.powerCut(0, { id: 1, startedAt: NOW, endedAt: ended });
		rig.now = ended + MINUTE;
		rig.run(2 * MINUTE);
		expect(rig.cooling()?.samples).toEqual(count(7, 500, 0));
		rig.run(1);
		expect(rig.cooling()?.samples).toEqual(count(8, 500, 0));
	});

	it("leaves a full 24 hours as it was", () => {
		const rig = new Rig();
		rig.begin();
		rig.end();
		const ended = rig.now;
		rig.run(DAY - 30);
		const full = count(FIRING_RECORD_LIMITS.cooling.samples, 500, 0);
		rig.powerCut(0, { id: 1, startedAt: NOW, endedAt: ended });
		expect(rig.cooling()?.samples).toEqual(full);
		rig.read = () => 80;
		rig.run(HOUR);
		expect(rig.cooling()?.samples).toEqual(full);
	});

	it("works out when the firing ended if no chunk says", () => {
		const rig = new Rig();
		rig.begin();
		rig.run(20 * MINUTE);
		rig.end();
		// cut before the last part chunk is written
		const ended = rig.now;
		rig.powerCut(0, { id: 1, startedAt: 0, endedAt: 0 });
		expect(rig.cooling()).toBeNull();
		rig.powerCut(0, { id: 1, startedAt: NOW, endedAt: ended });
		expect(rig.samples()).toEqual([...count(15, 500, 0), ...nulls(6)]);
		expect(rig.cooling()).toMatchObject({ startedAfter: 1200, samples: [] });
		rig.run(1);
		expect(rig.cooling()?.samples).toEqual([500]);
	});

	it("knows when the firing ended from the cooling's first sample", () => {
		for (const last of [500, Number.NaN]) {
			// the clock syncs during the firing, too late to time its start
			const rig = new Rig({ synced: false });
			rig.begin();
			rig.run(5 * MINUTE);
			rig.synced = true;
			// every firing sample is already written, so no part chunk holds the end
			rig.run(9 * MINUTE + 50);
			expect(rig.flash.size).toBe(1);
			rig.read = () => last;
			rig.end();
			const ended = rig.now;
			rig.run(1);
			expect(rig.flash.size).toBe(2);
			rig.read = () => 450;
			rig.run(5 * MINUTE);
			rig.powerCut(MINUTE, { id: 1, startedAt: 0, endedAt: ended });
			expect(rig.cooling()).toEqual({
				startedAfter: 890,
				interval: 120,
				samples: [last === 500 ? 500 : null],
			});
			rig.run(20 * MINUTE);
			expect(rig.cooling()?.samples.slice(1)).toEqual([
				...nulls(3),
				...count(10, 450, 0),
			]);
		}
	});

	it("has room in flash for 24 hours of cooling", () => {
		const rig = new Rig();
		rig.begin();
		rig.end();
		rig.run(DAY);
		expect(rig.warnings).toEqual([]);
		expect([...rig.flash.keys()].filter((slot) => slot >= 240)).toEqual(
			count(121, 240)
		);
	});
});

// The end at 10 min couldn't be saved, so after a reset the firing is offered
// again, resumed and ends again at 40 min, while cooling chunks of the first
// end are still in flash.
describe("cooling left from an earlier end of the same firing", () => {
	function endedTwice() {
		const rig = new Rig();
		rig.read = () => 900;
		rig.begin();
		rig.run(10 * MINUTE + 30);
		rig.end();
		rig.run(20 * MINUTE);
		const left = [...rig.flash].filter(([slot]) => slot >= 240);
		rig.powerCut(0, { id: 1, startedAt: NOW });
		return { rig, left };
	}
	// resumes at 30 min 30 s, ends and cools for `cooling` seconds
	function endAgain(rig: Rig, cooling: number): number {
		rig.recorder.resume(rig.uptime, rig.now, NOW, rig.now);
		rig.run(9 * MINUTE + 30);
		rig.read = () => 700;
		rig.end();
		const ended = rig.now;
		rig.run(cooling);
		return ended;
	}

	it("isn't served while the firing awaits review", () => {
		const { rig, left } = endedTwice();
		expect(left.map(([slot]) => slot)).toEqual([240, 241]);
		expect(rig.cooling()).toBeNull();
	});

	it("is ignored after the new cooling, and its slot used next", () => {
		const { rig, left } = endedTwice();
		const ended = endAgain(rig, 13 * MINUTE);
		// it outlived the sweep, in the slot after the new chunks
		const [, [, chunk] = []] = left;
		if (!chunk) {
			throw new Error("No cooling chunk was written");
		}
		rig.flash.set(242, { ...chunk, offset: 7 });
		rig.powerCut(0, { id: 1, startedAt: NOW, endedAt: ended });
		expect(rig.cooling()).toEqual({
			startedAfter: 40 * MINUTE,
			interval: 120,
			samples: count(7, 700, 0),
		});
		rig.run(15 * MINUTE);
		expect(rig.flash.get(242)).toMatchObject({
			coolingOffset: 40 * MINUTE,
			offset: 7,
		});
		expect(rig.cooling()?.samples).toEqual(count(14, 700, 0));
	});

	it("is ignored when the power goes before the new cooling's first chunk", () => {
		const { rig, left } = endedTwice();
		// long enough to write the part firing chunk, which knows the new end
		const ended = endAgain(rig, 1);
		// the sweep's erases failed
		for (const [slot, chunk] of left) {
			rig.flash.set(slot, chunk);
		}
		rig.powerCut(0, { id: 1, startedAt: NOW, endedAt: ended });
		expect(rig.cooling()).toEqual({
			startedAfter: 40 * MINUTE,
			interval: 120,
			samples: [],
		});
		expect(rig.samples()).toHaveLength(41);
		// the new cooling carries on, and uses its slot
		rig.run(12 * MINUTE);
		expect(rig.cooling()?.samples).toEqual([null, ...count(6, 700, 0)]);
		expect(rig.flash.get(240)).toMatchObject({
			coolingOffset: 40 * MINUTE,
		});
	});

	it("gives way to new cooling in a later slot", () => {
		const { rig, left } = endedTwice();
		const ended = endAgain(rig, 13 * MINUTE);
		// the new cooling's first write failed, as did the sweep's erases
		for (const [slot, chunk] of left.slice(0, 1)) {
			rig.flash.set(slot, chunk);
		}
		// and no firing chunk knows the new end
		const slots = [...rig.flash.keys()].filter((slot) => slot < 240);
		rig.flash.delete(Math.max(...slots));
		rig.powerCut(0, { id: 1, startedAt: NOW, endedAt: ended });
		expect(rig.cooling()).toEqual({
			startedAfter: 40 * MINUTE,
			interval: 120,
			samples: [null, ...count(6, 700, 0)],
		});
	});

	it("gives way to a later end that only a cooling chunk knows", () => {
		const { rig } = endedTwice();
		const ended = endAgain(rig, 11 * MINUTE);
		// the second end's part chunk was lost, leaving the first end's
		const slots = [...rig.flash.keys()].filter((slot) => slot < 240);
		rig.flash.delete(Math.max(...slots));
		rig.powerCut(0, { id: 1, startedAt: NOW, endedAt: ended });
		expect(rig.cooling()?.startedAfter).toBe(40 * MINUTE);
		expect(rig.samples()).toHaveLength(41);
	});
});

test("records a whole firing and its cooling without a synced clock", () => {
	const rig = new Rig({ synced: false });
	rig.begin();
	rig.run(5 * MINUTE);
	rig.end();
	rig.run(5 * MINUTE);
	expect(rig.trace()).toEqual({
		interval: 60,
		samples: count(6, 500, 0),
		cooling: { startedAfter: 300, interval: 120, samples: [500, 500, 500] },
	});
});
