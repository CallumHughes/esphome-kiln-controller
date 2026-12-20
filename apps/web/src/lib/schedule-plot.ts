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

export function nearestEndpoint(
	points: readonly { seconds: number }[],
	seconds: number
) {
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

const MINUTE = 60;
const HOUR = 3600;
const DAY = 86_400;
// Round steps: clock minutes that divide an hour, then hours that divide a day.
const TICK_STEPS = [
	0.1,
	0.2,
	0.5,
	1,
	2,
	5,
	10,
	15,
	30,
	MINUTE,
	2 * MINUTE,
	5 * MINUTE,
	10 * MINUTE,
	15 * MINUTE,
	30 * MINUTE,
	HOUR,
	2 * HOUR,
	3 * HOUR,
	6 * HOUR,
	12 * HOUR,
	DAY,
	2 * DAY,
	7 * DAY,
];

/** Multiples of `step` from `offset`, up to `duration`. */
function steppedTicks(offset: number, step: number, duration: number) {
	const ticks: number[] = [];
	for (let index = 0; ; index += 1) {
		const seconds = Number((offset + index * step).toFixed(3));
		if (seconds > duration) {
			return ticks;
		}
		ticks.push(seconds);
	}
}

/** Local hours divisible by `hours`, or midnights `hours / 24` days apart. */
function hourTicks(startedAt: number, hours: number, duration: number) {
	const tick = new Date(startedAt * 1000);
	if (tick.getMinutes() || tick.getSeconds() || tick.getMilliseconds()) {
		tick.setHours(tick.getHours() + 1, 0, 0, 0);
	}
	// Stepping one hour at a time follows DST.
	while (tick.getHours() % Math.min(hours, 24)) {
		tick.setHours(tick.getHours() + 1);
	}
	const ticks: number[] = [];
	while (tick.getTime() / 1000 <= startedAt + duration) {
		ticks.push(tick.getTime() / 1000 - startedAt);
		if (hours < 24) {
			tick.setHours(tick.getHours() + hours);
		} else {
			tick.setDate(tick.getDate() + hours / 24);
		}
	}
	return ticks;
}

/** Smallest interval in seconds that a local time label can distinguish. */
export function clockPrecision(duration: number) {
	if (duration < 5) {
		return 0.01;
	}
	return duration < 5 * MINUTE ? 1 : MINUTE;
}

/**
 * At most `limit` axis ticks in elapsed seconds, on the smallest round step
 * that fits. With `startedAt` they fall on whole local hours (or minutes,
 * for firings too short to hold `limit` hours), following DST; without it,
 * on whole multiples of the step from the start.
 */
export function timeTicks(duration: number, limit: number, startedAt?: number) {
	const precision = startedAt === undefined ? 0 : clockPrecision(duration);
	const step =
		TICK_STEPS.find(
			(candidate) =>
				candidate >= precision && Math.floor(duration / candidate) + 1 <= limit
		) ?? Math.ceil(duration / Math.max(1, limit - 1) / (7 * DAY)) * 7 * DAY;
	if (startedAt === undefined) {
		return steppedTicks(0, step, duration);
	}
	if (step >= HOUR) {
		return hourTicks(startedAt, step / HOUR, duration);
	}
	// Steps under an hour divide it, so align to the local hour's marks.
	const start = new Date(startedAt * 1000);
	const into =
		start.getMinutes() * MINUTE +
		start.getSeconds() +
		start.getMilliseconds() / 1000;
	return steppedTicks((step - (into % step)) % step, step, duration);
}

/** Keep the seconds on sub-minute steps, even past the first minute. */
export function elapsedTick(seconds: number) {
	const hours = Math.floor(seconds / HOUR);
	const minutes = Math.floor((seconds % HOUR) / MINUTE);
	const rest = Number((seconds % MINUTE).toFixed(2));
	return [
		hours ? `${hours}h` : "",
		minutes ? `${minutes}m` : "",
		rest || seconds < MINUTE ? `${rest}s` : "",
	]
		.filter(Boolean)
		.join(" ");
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
