import type { FiringRecord } from "@esphome-kiln-controller/contract";
import { useState } from "react";

/** Seconds since the firing started (on the plan's time axis), and °C. */
export interface Sample {
	measured: number;
	seconds: number;
}

export type MeasuredPoint = Sample | { measured: null; seconds: number };

/** A line segment with no neighbours needs its own marker. */
export function isolatedSamples(line: readonly MeasuredPoint[]) {
	return line.filter(
		(point, index): point is Sample =>
			point.measured !== null &&
			typeof line[index - 1]?.measured !== "number" &&
			typeof line[index + 1]?.measured !== "number"
	);
}

// Enough for a 12-hour firing at the minimum spacing.
const LIMIT = 1500;
const MIN_SPACING = 30;
// Slack for the 5 s polling, before a missing sample counts as a gap.
const GAP_SLACK = 120;

/**
 * The recorded line's firing and cooling, to draw apart. The firing's runs to
 * the first cooling sample so the two meet, unless a sample is missing there.
 */
export function splitCooling(
	points: readonly MeasuredPoint[],
	coolingFrom = Number.POSITIVE_INFINITY
) {
	const found = points.findIndex(({ seconds }) => seconds >= coolingFrom);
	const start = found < 0 ? points.length : found;
	const joined =
		typeof points[start - 1]?.measured === "number" &&
		typeof points[start]?.measured === "number";
	return {
		firing: points.slice(0, joined ? start + 1 : start),
		cooling: points.slice(start),
	};
}

/** What the kiln recorded, on the plan's time axis. */
export interface RecordedLine {
	/** Seconds at which the cooling starts, once the firing has ended. */
	coolingFrom?: number;
	/** Samples after the last reading, when the kiln had none or was off. */
	missing: readonly MeasuredPoint[];
	/** Ends at a reading. */
	points: readonly MeasuredPoint[];
	/** Seconds between the newest samples. */
	spacing: number;
}

/**
 * The firing's samples, then its cooling's from the firing's end. Undefined
 * without a single reading.
 */
export function recordedLine({
	cooling,
	interval_s,
	samples,
}: Pick<FiringRecord, "cooling" | "interval_s" | "samples">):
	| RecordedLine
	| undefined {
	const points: MeasuredPoint[] = samples.map((measured, index) => ({
		seconds: index * interval_s,
		measured,
	}));
	for (const [index, measured] of (cooling?.samples ?? []).entries()) {
		points.push({
			seconds:
				(cooling?.started_after_s ?? 0) + index * (cooling?.interval_s ?? 0),
			measured,
		});
	}
	const end = points.findLastIndex(({ measured }) => measured !== null) + 1;
	return end > 0
		? {
				coolingFrom: cooling?.started_after_s,
				missing: points.slice(end),
				points: points.slice(0, end),
				spacing: cooling?.samples.length ? cooling.interval_s : interval_s,
			}
		: undefined;
}

/** The line, broken wherever a sample between two points is missing. */
function breakLine(
	line: readonly MeasuredPoint[],
	missing: readonly MeasuredPoint[]
) {
	const result: MeasuredPoint[] = [];
	let next = 0;
	for (const point of line) {
		const gap = missing[next];
		if (gap && gap.seconds < point.seconds) {
			result.push(gap);
			while ((missing[next]?.seconds ?? point.seconds) < point.seconds) {
				next += 1;
			}
		}
		result.push(point);
	}
	return result;
}

/**
 * The live readings from after the recorded line, starting at its last point
 * so the two draw as one line, or on their own after a gap. A sample the kiln
 * recorded as missing is always a gap. The slack is only for the time since
 * its last sample, which nothing is known about.
 */
export function liveTail(
	recorded: RecordedLine | undefined,
	live: readonly MeasuredPoint[]
): readonly MeasuredPoint[] {
	const last = recorded?.points.at(-1);
	if (!(recorded && last)) {
		return live;
	}
	const from = live.findIndex(
		({ measured, seconds }) => measured !== null && seconds > last.seconds
	);
	const first = live[from];
	if (!first) {
		return [];
	}
	const tail = breakLine([last, ...live.slice(from)], recorded.missing);
	if (tail[1]?.measured === null) {
		return tail.slice(2);
	}
	return first.seconds - last.seconds > recorded.spacing + GAP_SLACK
		? tail.slice(1)
		: tail;
}

/** Keep every other reading, both ends and the breaks between them. */
function thin(line: readonly MeasuredPoint[]) {
	const result: MeasuredPoint[] = [];
	let keep = true;
	for (const point of line) {
		if (point.measured === null) {
			if (result.at(-1)?.measured !== null) {
				result.push(point);
			}
			continue;
		}
		if (keep || point === line.at(-1)) {
			result.push(point);
		}
		keep = !keep;
	}
	return result;
}

/**
 * Keep the live trace only while this firing's chart is mounted. Mark outages
 * when a reading arrives so thinning a long firing never creates gaps. The
 * trace ends at its first reading at or below `until`.
 */
export function useMeasuredTrace(
	latest: Sample | undefined,
	duration: number,
	until = Number.NEGATIVE_INFINITY
) {
	const [line, setLine] = useState<readonly MeasuredPoint[]>([]);
	const last = line.at(-1);
	if (
		!latest ||
		(last &&
			(latest.seconds <= last.seconds ||
				(last.measured !== null && last.measured <= until)))
	) {
		return line;
	}
	const spacing = Math.max(MIN_SPACING, duration / LIMIT);
	const next = [...line];
	if (last && latest.seconds - last.seconds > spacing + GAP_SLACK) {
		next.push({ seconds: (last.seconds + latest.seconds) / 2, measured: null });
	}
	next.push(latest);
	// Join the live reading to the line even between retained samples.
	if (
		!last ||
		latest.seconds - last.seconds >= spacing ||
		latest.measured <= until
	) {
		setLine(next.length > LIMIT ? thin(next) : next);
	}
	return next;
}
