import type { TraceChunk } from "../../src/firing-recorder";

// The recorder's flash, counting its operations. It counts as it goes: a
// test reads the counts every simulated second for hours.
export class CountingFlash extends Map<number, TraceChunk> {
	writes = 0;
	// slots erased, in order
	readonly erased: number[] = [];

	override set(slot: number, chunk: TraceChunk): this {
		this.writes += 1;
		return super.set(slot, chunk);
	}
	override delete(slot: number): boolean {
		const erased = super.delete(slot);
		if (erased) {
			this.erased.push(slot);
		}
		return erased;
	}
}
