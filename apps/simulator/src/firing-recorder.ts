// The measured temperature of a firing and the cooling after it, for
// GET /kiln/firing: FiringRecorder in
// firmware/components/kiln_api/firing_recorder.*, minus the byte format. Keep
// the two in step; test/firing-recorder.test.ts covers both sides' behaviour.
//
// It only watches: nothing here may affect the control loop. begin(),
// resume(), end() and discard() change RAM only. All flash work is in
// service(), at most one write or erase per call.
import { FIRING_RECORD_LIMITS } from "@esphome-kiln-controller/contract";

type SectionName = "firing" | "cooling";

// samples are held as the firmware's int16 tenths of a degree
export const NO_READING = -32_768;
const MAX_TENTHS = 32_767;

// Flash slots: 240 for the firing (about 5 days), then 121 for the cooling:
// 24 h in sixes, after a first chunk of one sample.
const LAYOUT = {
	firing: { firstSlot: 0, slots: 240, chunk: 15 },
	cooling: { firstSlot: 240, slots: 121, chunk: 6 },
} as const;
const SLOTS = LAYOUT.firing.slots + LAYOUT.cooling.slots;

const LAST_COOLING_SAMPLE_AT =
	(FIRING_RECORD_LIMITS.cooling.samples - 1) *
	FIRING_RECORD_LIMITS.cooling.interval;

// Which firing a trace is of. An id alone isn't enough: on the device one can
// be given out again if the firing's records are lost.
export interface TracedFiring {
	id: number;
	// what was fired, from traced(), where the firmware has the CRC of the
	// snapshot's record
	snapshot: string;
	// unix seconds, 0 when the clock wasn't synced
	startedAt: number;
}

// A run of samples, written once and never changed.
export interface TraceChunk {
	// seconds from the firing's start to its end, null if it hadn't ended
	coolingOffset: number | null;
	id: number;
	interval: number;
	// index of samples[0] in its section, at `interval`
	offset: number;
	// times the firing had been resumed: which run of it wrote this
	resumes: number;
	samples: number[];
	section: SectionName;
	// TracedFiring.snapshot
	snapshot: string;
}

// "Flash": the chunks by slot. It outlives the recorder, as NVS does a reset.
export type TraceFlash = Map<number, TraceChunk>;

// The firing load() rebuilds.
export interface StoredFiring extends TracedFiring {
	// unix seconds, 0 if it ended without a synced clock. Leave out for an
	// interrupted firing.
	endedAt?: number;
	// Times it had been resumed when it ended, null if no checkpoint of it
	// survived. Only used once it has ended.
	resumes: number | null;
}

// The firing resume() carries on.
export interface ResumedFiring extends TracedFiring {
	// including this one
	resumes: number;
	// its last checkpoint's time, in unix seconds
	savedAt: number;
}

export interface FiringTrace {
	cooling: {
		interval: number;
		samples: (number | null)[];
		startedAfter: number;
	} | null;
	interval: number;
	// whether samples remain after these
	more: boolean;
	samples: (number | null)[];
}

interface Section {
	interval: number;
	nextSlot: number;
	samples: number[];
	// samples before this index are in flash, or never will be
	written: number;
}

type Phase =
	// nothing recorded
	| "empty"
	| "firing"
	// loaded after a reset, until resumed or discarded
	| "interrupted"
	| "cooling"
	// loaded after a reset, until the clock says how long the kiln has cooled
	| "awaiting-clock"
	| "finished";

const NO_FIRING: TracedFiring = { id: 0, startedAt: 0, snapshot: "" };

const sameFiring = (a: TracedFiring, b: TracedFiring) =>
	a.id === b.id && a.startedAt === b.startedAt && a.snapshot === b.snapshot;

const f32 = Math.fround;

// lround(value * 10.0f) on a 32-bit float
export function toTenths(temperature: number): number {
	if (!Number.isFinite(temperature)) {
		return NO_READING;
	}
	const scaled = f32(f32(temperature) * 10);
	const rounded = Math.sign(scaled) * Math.floor(Math.abs(scaled) + 0.5);
	// + 0 turns -0 into 0
	return Math.max(-MAX_TENTHS, Math.min(MAX_TENTHS, rounded)) + 0;
}

export const fromTenths = (tenths: number) =>
	tenths === NO_READING ? null : tenths / 10;

const newSection = (name: SectionName): Section => ({
	interval: FIRING_RECORD_LIMITS[name].interval,
	samples: [],
	written: 0,
	nextSlot: 0,
});

const lastSampleAt = ({ samples, interval }: Section) =>
	Math.max(0, samples.length - 1) * interval;

// Keep the even samples at twice the interval. A full section is flushed long
// before the next sample is due, so all of it is in flash by now.
function thin(section: Section): void {
	section.samples = section.samples.filter((_, i) => i % 2 === 0);
	section.interval *= 2;
	section.written = section.samples.length;
}

export class FiringRecorder {
	readonly #flash: TraceFlash;
	readonly #readyTenths: number;
	readonly #warn: (message: string) => void;

	#traced: TracedFiring = NO_FIRING;
	// times it has been resumed, written in its chunks
	#resumes = 0;
	#phase: Phase = "empty";
	#firing = newSection("firing");
	#cooling = newSection("cooling");
	#coolingOffset: number | null = null;
	// uptime at which the section being sampled began. Negative when that was
	// before this boot.
	#sectionStart = 0;
	#endedAt = 0;
	// whether this firing's chunks go to flash
	#persist: boolean;
	// highest slot that may hold a chunk left by an earlier firing
	#sweep = -1;
	#warnedFull: boolean;

	constructor(
		flash: TraceFlash,
		readyTemperature: number,
		warn: (message: string) => void = () => undefined
	) {
		this.#flash = flash;
		this.#readyTenths = readyTemperature * 10;
		this.#warn = warn;
		this.#persist = false;
		this.#warnedFull = false;
	}

	#reset(firing: TracedFiring, phase: Phase, persist: boolean): void {
		this.#traced = firing;
		this.#resumes = 0;
		this.#phase = phase;
		this.#firing = newSection("firing");
		this.#cooling = newSection("cooling");
		this.#coolingOffset = null;
		this.#sectionStart = 0;
		this.#endedAt = 0;
		this.#persist = persist;
		this.#sweep = persist ? SLOTS - 1 : -1;
		this.#warnedFull = false;
	}

	// At boot: rebuild the interrupted or last firing from its chunks.
	load({ endedAt, resumes, ...traced }: StoredFiring): void {
		const { id, startedAt, snapshot } = traced;
		const ended = endedAt !== undefined;
		// without the count, nothing written now could be trusted later either
		const persist = !ended || resumes !== null;
		this.#reset(traced, ended ? "finished" : "interrupted", persist);
		this.#resumes = resumes ?? 0;
		for (let slot = 0; slot < SLOTS; slot += 1) {
			const chunk = this.#flash.get(slot);
			if (chunk?.id === id && chunk.snapshot === snapshot) {
				// A firing whose end couldn't be saved can be resumed and end again.
				// Only the run that really ended it knows when that was, and what came
				// after. Firing samples are good whichever run took them.
				this.#loadChunk(slot, chunk, ended && chunk.resumes === resumes);
			}
		}
		const firing = this.#firing;
		firing.written = firing.samples.length;
		this.#cooling.written = this.#cooling.samples.length;
		if (!ended) {
			return;
		}
		// The clock may have been set back, but the firing can't have ended before
		// its last sample.
		if (this.#coolingOffset === null && startedAt && endedAt >= startedAt) {
			this.#coolingOffset = Math.max(endedAt - startedAt, lastSampleAt(firing));
		}
		if (this.#coolingOffset === null) {
			return;
		}
		// As many samples as end() left, whatever was lost off the end, so the
		// indexes `since` counts by don't move. + 1 as one due at the end counts.
		this.#padGap("firing", this.#coolingOffset + 1);
		if (endedAt && !this.#cooled()) {
			this.#endedAt = endedAt;
			this.#phase = "awaiting-clock";
		}
	}

	// Slots are in the order written, so intervals only get coarser.
	#loadChunk(slot: number, chunk: TraceChunk, lastRun: boolean): void {
		if (chunk.section === "cooling" && !lastRun) {
			return;
		}
		const section = this.#section(chunk.section);
		// one run ends once, so every chunk that has this agrees
		if (lastRun) {
			this.#coolingOffset = chunk.coolingOffset ?? this.#coolingOffset;
		}
		while (section.interval < chunk.interval) {
			thin(section);
		}
		while (section.samples.length < chunk.offset) {
			section.samples.push(NO_READING);
		}
		for (const [i, sample] of chunk.samples.entries()) {
			section.samples[chunk.offset + i] = sample;
		}
		section.nextSlot = slot - LAYOUT[chunk.section].firstSlot + 1;
	}

	// A firing starts. `persist` is whether its record was saved: an unsaved
	// firing's id can be used again after a reset, so its trace stays in RAM.
	begin(
		firing: TracedFiring,
		uptime: number,
		reading: number,
		{ persist = true }: { persist?: boolean } = {}
	): void {
		this.#reset(firing, "firing", persist);
		this.#sectionStart = uptime;
		this.#push("firing", toTenths(reading));
	}

	// An interrupted firing carries on. Every sample due while the power was off
	// is null. `now` is unix seconds. Unless it's the firing load() rebuilt, the
	// trace held is forgotten and an empty one started for it.
	resume(
		{ resumes, savedAt, ...firing }: ResumedFiring,
		uptime: number,
		now: number
	): void {
		if (!(this.#phase === "interrupted" && sameFiring(this.#traced, firing))) {
			this.#reset(firing, "interrupted", true);
		}
		this.#resumes = resumes;
		const { startedAt } = firing;
		const last = lastSampleAt(this.#firing);
		const elapsed = Math.max(
			last,
			startedAt ? now - startedAt : last + now - savedAt
		);
		this.#padGap("firing", elapsed);
		this.#sectionStart = uptime - elapsed;
		this.#phase = "firing";
	}

	// The firing completed, was cancelled or hit a fault: record the cooling.
	// The firing is left with floor(elapsed / interval) + 1 samples: one due
	// right now takes this reading, and any missed before it are null.
	end(uptime: number, reading: number): void {
		if (this.#phase !== "firing") {
			return;
		}
		this.#coolingOffset = uptime - this.#sectionStart;
		this.#pad("firing", this.#coolingOffset);
		if (
			this.#firing.samples.length * this.#firing.interval ===
			this.#coolingOffset
		) {
			this.#push("firing", toTenths(reading));
		}
		this.#sectionStart = uptime;
		this.#phase = "cooling";
		this.#push("cooling", toTenths(reading));
	}

	// The interrupted firing was discarded. Its chunks stay until the next
	// firing sweeps them. Does nothing if another firing's trace is held.
	discard(firing: TracedFiring): void {
		if (this.#phase === "interrupted" && sameFiring(this.#traced, firing)) {
			this.#reset(NO_FIRING, "empty", false);
		}
	}

	// Once a second, after the control work. `now` is unix seconds, 0 while the
	// clock isn't synced. `reading` is NaN without a fresh one.
	service(uptime: number, now: number, reading: number): void {
		if (this.#phase === "awaiting-clock" && now >= this.#endedAt) {
			this.#continueCooling(uptime, now);
		}
		const elapsed = uptime - this.#sectionStart;
		if (this.#phase === "firing") {
			this.#sample("firing", elapsed, toTenths(reading));
		} else if (this.#phase === "cooling") {
			this.#sample(
				"cooling",
				Math.min(elapsed, LAST_COOLING_SAMPLE_AT),
				toTenths(reading)
			);
		}
		this.#useFlash();
	}

	// A page of what GET /kiln/firing serves of a firing, less the first `since`
	// samples. Empty for a firing it doesn't hold.
	trace(firing: TracedFiring, since = 0): FiringTrace {
		if (firing.id === 0 || !sameFiring(this.#traced, firing)) {
			return {
				interval: FIRING_RECORD_LIMITS.firing.interval,
				samples: [],
				cooling: null,
				more: false,
			};
		}
		const { interval, samples } = this.#firing;
		const end = since + FIRING_RECORD_LIMITS.page.samples;
		// where the page is within the cooling's samples
		const coolingAt = (index: number) => Math.max(0, index - samples.length);
		return {
			interval,
			samples: samples.slice(since, end).map(fromTenths),
			cooling:
				this.#coolingOffset === null
					? null
					: {
							startedAfter: this.#coolingOffset,
							interval: this.#cooling.interval,
							samples: this.#cooling.samples
								.slice(coolingAt(since), coolingAt(end))
								.map(fromTenths),
						},
			more: end < samples.length + this.#cooling.samples.length,
		};
	}

	#section(name: SectionName): Section {
		return name === "firing" ? this.#firing : this.#cooling;
	}

	// a recorded sample is at or below ready_temperature, or 24 h are up
	#cooled(): boolean {
		const { samples } = this.#cooling;
		return (
			samples.length >= FIRING_RECORD_LIMITS.cooling.samples ||
			samples.some((s) => s !== NO_READING && s <= this.#readyTenths)
		);
	}

	#continueCooling(uptime: number, now: number): void {
		const { samples, interval } = FIRING_RECORD_LIMITS.cooling;
		const elapsed = Math.max(lastSampleAt(this.#cooling), now - this.#endedAt);
		if (elapsed >= samples * interval) {
			this.#phase = "finished";
			return;
		}
		this.#padGap("cooling", elapsed);
		this.#sectionStart = uptime - elapsed;
		this.#phase = "cooling";
	}

	// Take the sample due by `elapsed`, if any. Earlier ones missed are null.
	#sample(name: SectionName, elapsed: number, tenths: number): void {
		const section = this.#section(name);
		if (elapsed < section.samples.length * section.interval) {
			return;
		}
		while ((section.samples.length + 1) * section.interval <= elapsed) {
			this.#push(name, NO_READING);
		}
		this.#push(name, tenths);
	}

	// Null for every sample due before `elapsed`.
	#pad(name: SectionName, elapsed: number): void {
		const section = this.#section(name);
		while (section.samples.length * section.interval < elapsed) {
			this.#push(name, NO_READING);
		}
	}

	// The same across a power cut, with nothing left to write.
	#padGap(name: SectionName, elapsed: number): void {
		this.#pad(name, elapsed);
		const section = this.#section(name);
		section.written = section.samples.length;
	}

	#push(name: SectionName, tenths: number): void {
		const section = this.#section(name);
		if (
			name === "firing" &&
			section.samples.length >= FIRING_RECORD_LIMITS.firing.samples
		) {
			thin(section);
		}
		section.samples.push(tenths);
		if (name === "cooling" && this.#phase === "cooling" && this.#cooled()) {
			this.#phase = "finished";
		}
	}

	// At most one write or erase.
	#useFlash(): void {
		if (!this.#persist) {
			return;
		}
		const firingDone =
			this.#phase !== "firing" ||
			this.#firing.samples.length >= FIRING_RECORD_LIMITS.firing.samples;
		if (
			!(
				this.#writeChunk("firing", firingDone) ||
				this.#writeChunk("cooling", this.#phase === "finished")
			)
		) {
			this.#eraseStale();
		}
	}

	// Write the next full chunk, or what's left once the section is `done`.
	#writeChunk(name: SectionName, done: boolean): boolean {
		const { firstSlot, slots, chunk } = LAYOUT[name];
		const section = this.#section(name);
		while (section.written < section.samples.length) {
			const offset = section.written;
			// The cooling's first sample is written at once, even if it's null: its
			// chunk may be the only one that holds when the firing ended.
			const firstCooling = name === "cooling" && offset === 0;
			const whole = firstCooling ? 1 : chunk;
			const samples = section.samples.slice(offset, offset + whole);
			if (samples.length < whole && !done) {
				return false;
			}
			// written once, whatever comes of it: there are no retries
			section.written += samples.length;
			// a missing chunk reads as null anyway
			if (!firstCooling && samples.every((s) => s === NO_READING)) {
				continue;
			}
			if (section.nextSlot >= slots) {
				if (!this.#warnedFull) {
					this.#warnedFull = true;
					this.#warn("Firing trace storage is full: the rest is kept in RAM");
				}
				continue;
			}
			this.#flash.set(firstSlot + section.nextSlot, {
				id: this.#traced.id,
				snapshot: this.#traced.snapshot,
				resumes: this.#resumes,
				section: name,
				interval: section.interval,
				offset,
				coolingOffset: this.#coolingOffset,
				samples,
			});
			section.nextSlot += 1;
			return true;
		}
		return false;
	}

	// Erase the highest slot left by an earlier firing, skipping empty slots
	// and those this firing has used.
	#eraseStale(): void {
		while (this.#sweep >= 0) {
			const slot = this.#sweep;
			this.#sweep -= 1;
			const name = slot < LAYOUT.cooling.firstSlot ? "firing" : "cooling";
			const used = LAYOUT[name].firstSlot + this.#section(name).nextSlot;
			if (slot >= used && this.#flash.delete(slot)) {
				return;
			}
		}
	}
}
