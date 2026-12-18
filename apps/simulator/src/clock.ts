// Runs the kiln's 1 s update loop at `speed` times real time. Timers can't fire
// every millisecond, so it wakes at most every 50 ms and runs the ticks owed
// since the last wake.
import type { SimulatedKiln } from "./kiln";

const MAX_WAKE_MS = 50;
// ticks run per wake at most, so a stalled process doesn't lock up catching up
const MAX_TICKS_PER_WAKE = 100_000;

export function startClock(kiln: SimulatedKiln, speed: number): () => void {
	const msPerTick = 1000 / speed;
	let last = performance.now();
	let owed = 0;
	const timer = setInterval(
		() => {
			const now = performance.now();
			owed += (now - last) / msPerTick;
			last = now;
			const ticks = Math.min(Math.floor(owed), MAX_TICKS_PER_WAKE);
			owed -= ticks;
			if (owed > MAX_TICKS_PER_WAKE) {
				owed = 0;
			}
			for (let i = 0; i < ticks; i += 1) {
				kiln.tick();
			}
		},
		Math.min(MAX_WAKE_MS, msPerTick)
	);
	return () => clearInterval(timer);
}
