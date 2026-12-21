import type { FiringRecord } from "@esphome-kiln-controller/contract";

// How fast the kiln cools after a firing (#100), from the kiln's own samples:
// their spacing is in kiln time, so neither a wrong browser clock nor a sped-up
// simulator changes it. For information only.

/** The newest samples the rate is taken over: 14 min at one every 2 min. */
export const RATE_WINDOW = 8;
/** The fewest samples in a row that give a rate: 8 min. */
export const RATE_MINIMUM = 5;
/** °C/h. A slower change than this counts as steady. */
export const STEADY_LIMIT = 5;

// A well-insulated kiln's last hours can be slower than STEADY_LIMIT, where the
// slope over 14 min is mostly noise. The time left then uses the last hour.
const SLOW_WINDOW = 30;
const SLOW_MINIMUM = 15;
/** °C/h. Slower than this, there's no saying when it will be cool. */
const SLOW_LIMIT = 1;

/** °C. The kiln may have started warm, so the room is taken as no warmer. */
const ROOM_MAXIMUM = 25;
/** °C. Closer to the room than this, the time left grows without limit. */
const ROOM_MARGIN = 5;
/** Seconds. The estimate is too rough to show to the minute. */
const ROUND_TO = 15 * 60;

/**
 * The least-squares slope of the newest samples in °C/h, positive while
 * the temperature falls, and their average. Undefined without enough of them in
 * a row up to the newest: a missing sample starts the count again.
 */
function newestSlope(
	cooling: FiringRecord["cooling"],
	window: number,
	minimum: number
) {
	if (!cooling) {
		return;
	}
	const { interval_s, samples } = cooling;
	const run = samples
		.slice(samples.lastIndexOf(null) + 1)
		.slice(-window)
		.filter((sample) => sample !== null);
	if (run.length < minimum) {
		return;
	}
	const middle = (run.length - 1) / 2;
	let rise = 0;
	let spread = 0;
	let total = 0;
	for (const [index, sample] of run.entries()) {
		rise += (index - middle) * sample;
		spread += (index - middle) ** 2;
		total += sample;
	}
	// Only drops floating-point error, so a slope of exactly 5 isn't just under
	// it. + 0 turns -0 into 0.
	const rate = Number(((-rise / spread) * (3600 / interval_s)).toFixed(6)) + 0;
	return { average: total / run.length, rate };
}

/** The slope over the last 14 min, in °C/h. */
export function coolingRate(
	cooling: FiringRecord["cooling"]
): number | undefined {
	return newestSlope(cooling, RATE_WINDOW, RATE_MINIMUM)?.rate;
}

/** Rounds for display only, after deciding what the slope counts as. */
export function describeCoolingRate(rate: number | undefined) {
	if (rate === undefined) {
		return "Cooling rate unavailable";
	}
	if (rate >= STEADY_LIMIT) {
		return `Cooling at ${Math.round(rate)} °C/h`;
	}
	return rate <= -STEADY_LIMIT ? "Temperature rising" : "Temperature steady";
}

interface CoolingTarget {
	/** Of the firing, in °C: the nearest thing to a room temperature. */
	startTemperature: number;
	/** The kiln's opening threshold, in °C. */
	threshold: number;
}

/**
 * Roughly how many seconds after the newest sample the kiln reaches the
 * threshold. It loses heat in proportion to how far it is above the room
 * (Newton's law of cooling), so it slows down as it cools. Undefined when the
 * samples can't say.
 */
export function coolingTime(
	cooling: FiringRecord["cooling"],
	{ startTemperature, threshold }: CoolingTarget
): number | undefined {
	let slope = newestSlope(cooling, RATE_WINDOW, RATE_MINIMUM);
	if (slope && Math.abs(slope.rate) < STEADY_LIMIT) {
		slope = newestSlope(cooling, SLOW_WINDOW, SLOW_MINIMUM);
	}
	const now = cooling?.samples.at(-1);
	const room = Math.min(startTemperature, ROOM_MAXIMUM);
	if (
		!slope ||
		slope.rate < SLOW_LIMIT ||
		typeof now !== "number" ||
		now <= threshold ||
		threshold - room < ROOM_MARGIN
	) {
		return undefined;
	}
	const hours =
		((slope.average - room) / slope.rate) *
		Math.log((now - room) / (threshold - room));
	// Only a run of false readings averages below the room.
	return hours > 0 ? hours * 3600 : undefined;
}

/**
 * The next quarter of an hour at or after a time in Unix seconds. Undefined
 * past what a Date can hold: showing an invalid one would throw and take Stop
 * off the page.
 */
export function roundUp(seconds: number): Date | undefined {
	const date = new Date(Math.ceil(seconds / ROUND_TO) * ROUND_TO * 1000);
	return Number.isFinite(date.getTime()) ? date : undefined;
}

/**
 * When the kiln should reach the threshold, by its own clock, rounded up to a
 * quarter of an hour. Undefined when `coolingTime` is, or without a valid date.
 */
export function coolingFinish(
	cooling: FiringRecord["cooling"],
	startedAt: number,
	target: CoolingTarget
): Date | undefined {
	const left = coolingTime(cooling, target);
	if (!cooling || left === undefined) {
		return undefined;
	}
	const { interval_s, samples, started_after_s } = cooling;
	const newest =
		startedAt + started_after_s + (samples.length - 1) * interval_s;
	return roundUp(newest + left);
}
