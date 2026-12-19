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
