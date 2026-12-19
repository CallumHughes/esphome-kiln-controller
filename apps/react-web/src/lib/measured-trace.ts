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
 * Keep the trace only while this firing's plan is mounted. Mark outages
 * when a reading arrives so thinning a long firing never creates gaps.
 */
export function useMeasuredTrace(latest: Sample | undefined, duration: number) {
	const [line, setLine] = useState<readonly MeasuredPoint[]>([]);
	const last = line.at(-1);
	if (!latest || (last && latest.seconds <= last.seconds)) {
		return line;
	}
	const spacing = Math.max(MIN_SPACING, duration / LIMIT);
	const next = [...line];
	if (last && latest.seconds - last.seconds > spacing + GAP_SLACK) {
		next.push({ seconds: (last.seconds + latest.seconds) / 2, measured: null });
	}
	next.push(latest);
	// Join the live reading to the line even between retained samples.
	if (!last || latest.seconds - last.seconds >= spacing) {
		setLine(next.length > LIMIT ? thin(next) : next);
	}
	return next;
}
