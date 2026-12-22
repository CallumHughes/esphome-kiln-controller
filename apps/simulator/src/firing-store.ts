// The firing checkpoint: FiringStore in firmware/components/kiln_api/firing_store.*,
// minus the byte format. The records are kept as objects, in memory only, and
// survive SimulatedKiln.powerCut() the way flash survives a reset. Writes
// never fail here; the firmware's host tests cover failing flash.
import type { TracedFiring } from "./firing-recorder";
import type { Step } from "./schedule-runner";

export function firingPeak(peak: number, current: number): number {
	return Number.isFinite(current) ? Math.max(peak, current) : peak;
}

// What was fired, copied when it started.
export interface FiringSnapshot {
	id: number;
	name: string;
	// unix seconds, 0 when the clock wasn't synced
	startedAt: number;
	startTemperature: number;
	steps: Step[];
}

// The firing as the recorder knows it. `snapshot` tells apart firings given the
// same id: the firmware uses the CRC of the snapshot's record.
export const traced = ({
	id,
	startedAt,
	startTemperature,
	name,
	steps,
}: FiringSnapshot): TracedFiring => ({
	id,
	startedAt,
	snapshot: JSON.stringify([id, startedAt, startTemperature, name, steps]),
});

export interface FiringProgress {
	// seconds of hold still to run, 0 while ramping
	holdRemaining: number;
	id: number;
	peakTemperature: number;
	// "hold" once the step's hold has begun
	phase: "ramp" | "hold";
	resumes: number;
	// unix seconds, 0 when the clock wasn't synced
	savedAt: number;
	sequence: number;
	step: number;
	targetTemperature: number;
	temperature: number;
}

export type FiringOutcome = "completed" | "cancelled" | "fault" | "discarded";

export interface FiringEnd {
	endedAt: number;
	id: number;
	outcome: FiringOutcome;
	peakTemperature: number;
}

export interface InterruptedFiring {
	// null when no valid checkpoint of this firing survived
	progress: FiringProgress | null;
	snapshot: FiringSnapshot;
}

export class FiringStore {
	// "flash": the snapshot by id parity, two progress copies, the end
	readonly #snapshots: (FiringSnapshot | undefined)[] = [undefined, undefined];
	readonly #progress: (FiringProgress | undefined)[] = [undefined, undefined];
	#end: FiringEnd | undefined;

	// RAM, rebuilt by load()
	#interrupted: InterruptedFiring | null = null;
	#nextId = 1;
	#nextSequence = 1;
	// the running firing whose snapshot is saved, or 0
	#recorded = 0;
	#progressCopy = 1;

	// FiringStore::load(), at boot
	load(): void {
		const ended = this.#end?.id ?? 0;
		const snapshot = this.#newestSnapshot();
		const progress = this.#progress.filter((copy) => copy !== undefined);
		const ids = [ended, snapshot?.id ?? 0, ...progress.map((copy) => copy.id)];
		this.#nextId = Math.max(...ids) + 1;
		this.#recorded = 0;
		this.#nextSequence =
			Math.max(0, ...progress.map((copy) => copy.sequence)) + 1;
		const [first, second] = this.#progress;
		this.#progressCopy =
			second && (!first || second.sequence > first.sequence) ? 1 : 0;
		this.#interrupted =
			snapshot && snapshot.id > ended
				? { snapshot, progress: this.#latestProgress(snapshot.id) }
				: null;
	}

	#newestSnapshot(): FiringSnapshot | undefined {
		const [first, second] = this.#snapshots;
		if (!(first && second)) {
			return first ?? second;
		}
		return first.id > second.id ? first : second;
	}

	// the newest checkpoint of firing `id`, or null
	#latestProgress(id: number): FiringProgress | null {
		let latest: FiringProgress | null = null;
		for (const copy of this.#progress) {
			if (copy?.id === id && (!latest || copy.sequence > latest.sequence)) {
				latest = copy;
			}
		}
		return latest;
	}

	get interrupted(): InterruptedFiring | null {
		return this.#interrupted;
	}

	// Only the newest matching records can represent the last firing.
	get summary() {
		const snapshot = this.#newestSnapshot();
		if (!snapshot || snapshot.id !== this.#end?.id) {
			return null;
		}
		return {
			snapshot,
			end: this.#end,
			// which run of the firing ended it, null if no checkpoint survived
			resumes: this.#latestProgress(snapshot.id)?.resumes ?? null,
		};
	}

	get lastEnd(): FiringEnd | undefined {
		return this.#end;
	}

	// Record a new firing and return its id, never 0. The firmware gives an
	// id to a firing it couldn't save too; here every save succeeds.
	begin(snapshot: Omit<FiringSnapshot, "id">): number {
		this.#interrupted = null;
		const id = this.#nextId;
		this.#nextId += 1;
		this.#snapshots[id % 2] = { ...snapshot, id };
		this.#recorded = id;
		return id;
	}

	// whether firing `id` has its snapshot saved: begun or resumed, not ended
	recorded(id: number): boolean {
		return id !== 0 && id === this.#recorded;
	}

	checkpoint(progress: Omit<FiringProgress, "sequence">): void {
		if (!this.recorded(progress.id)) {
			return;
		}
		const copy = 1 - this.#progressCopy;
		this.#progress[copy] = { ...progress, sequence: this.#nextSequence };
		this.#nextSequence += 1;
		this.#progressCopy = copy;
	}

	resume(id: number, now: number, temperature: number): boolean {
		const progress = this.#interrupted?.progress;
		if (!progress || progress.id !== id) {
			return false;
		}
		this.#recorded = id;
		const resumed = {
			...progress,
			peakTemperature: firingPeak(progress.peakTemperature, temperature),
			savedAt: now,
			targetTemperature: temperature,
			temperature,
			resumes: progress.resumes + 1,
		};
		// Both progress copies must carry the new count before heating.
		this.checkpoint(resumed);
		this.checkpoint(resumed);
		this.#interrupted = null;
		return true;
	}

	end(
		id: number,
		outcome: FiringOutcome,
		endedAt: number,
		peakTemperature: number
	): void {
		if (this.#interrupted?.snapshot.id === id) {
			this.#interrupted = null;
		}
		if (this.#recorded === id) {
			this.#recorded = 0;
		}
		if (id) {
			this.#end = { id, outcome, endedAt, peakTemperature };
		}
	}
}
