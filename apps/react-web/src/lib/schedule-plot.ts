import type { ScheduleStep } from "@esphome-kiln-controller/contract";

export interface Endpoint {
	phase: "Start" | "Ramp end" | "Hold end";
	seconds: number;
	step: number;
	temperature: number;
}

/** Elapsed time, starting at zero. Only accepts validated steps. */
export function schedulePlot(
	steps: readonly ScheduleStep[],
	startTemperature: number
) {
	const points: Endpoint[] = [
		{ seconds: 0, temperature: startTemperature, step: 0, phase: "Start" },
	];
	let seconds = 0;
	let temperature = startTemperature;
	for (const [index, [ramp, target, hold]] of steps.entries()) {
		const step = index + 1;
		if (target !== temperature) {
			seconds += (Math.abs(target - temperature) / ramp) * 3600;
			temperature = target;
			points.push({ seconds, temperature, step, phase: "Ramp end" });
		}
		if (hold > 0) {
			seconds += hold * 60;
			points.push({ seconds, temperature, step, phase: "Hold end" });
		}
	}
	return { points, durationSeconds: seconds };
}

export function nearestEndpoint(points: readonly Endpoint[], seconds: number) {
	for (const [index, point] of points.entries()) {
		const next = points[index + 1];
		if (!next || seconds <= (point.seconds + next.seconds) / 2) {
			return index;
		}
	}
	return 0;
}

export function formatDuration(seconds: number) {
	if (Math.round(seconds) < 60) {
		return seconds > 0 && seconds < 1 ? "<1s" : `${Math.round(seconds)}s`;
	}
	const minutes = Math.round(seconds / 60);
	return minutes >= 60
		? `${Math.floor(minutes / 60)}h ${minutes % 60}m`
		: `${minutes}m`;
}

const HOUR = 3600;
const SHORT_INTERVALS = [1, 5, 10, 15, 30, 60, 300, 600, 900, 1800];

/** Candidate ticks in elapsed seconds. Recharts skips evenly for narrower plots. */
export function localTimeTicks(startedAt: number, duration: number) {
	if (duration < 3) {
		return;
	}
	const start = new Date(startedAt * 1000);
	const offset = start.getMinutes() * 60 + start.getSeconds();
	const ticks: number[] = [];
	if (duration > 48 * HOUR) {
		// Bound the candidate count for long holds, keeping ticks on local hours across DST.
		const hours = Math.ceil(duration / (48 * HOUR));
		const tick = new Date(start);
		tick.setHours(start.getHours() + (offset === 0 ? 0 : 1), 0, 0, 0);
		while (tick.getTime() / 1000 <= startedAt + duration) {
			ticks.push(tick.getTime() / 1000 - startedAt);
			tick.setHours(tick.getHours() + hours);
		}
		return ticks;
	}
	const interval =
		duration >= 3 * HOUR
			? HOUR
			: (SHORT_INTERVALS.find(
					(step) => step >= duration / 10 && (duration < 300 || step >= 60)
				) ?? HOUR);
	const first = (interval - (offset % interval)) % interval;
	for (let seconds = first; seconds <= duration; seconds += interval) {
		ticks.push(seconds);
	}
	return ticks;
}

/**
 * The least time a running firing can still take, from the kiln's step and
 * setpoint. The firmware ramps the setpoint at the planned rate but only
 * starts a hold, or moves on, once the measured temperature reaches the
 * target, so a slow kiln falls behind the plan. The state does not say how
 * much of a started hold is left, so a setpoint at the target counts it as
 * done. Only accepts validated steps.
 */
export function remainingSeconds(
	steps: readonly ScheduleStep[],
	step: number,
	startTemperature: number,
	setpoint: number
) {
	let seconds = 0;
	let from = startTemperature;
	for (const [index, [ramp, target, hold]] of steps.entries()) {
		if (index === step) {
			// A setpoint outside this ramp (after a restore, say) counts as its start.
			const left = Math.min(
				Math.abs(target - setpoint),
				Math.abs(target - from)
			);
			seconds += (left / ramp) * 3600 + (setpoint === target ? 0 : hold * 60);
		} else if (index > step) {
			seconds += (Math.abs(target - from) / ramp) * 3600 + hold * 60;
		}
		from = target;
	}
	return seconds;
}
