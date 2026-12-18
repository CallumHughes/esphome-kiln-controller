import type { ScheduleStep } from "@esphome-kiln-controller/contract";

export type PlotData = [number[], number[]];

export function schedulePlot(
	steps: ScheduleStep[],
	startTime: number,
	startTemperature: number,
) {
	let time = startTime;
	let temperature = startTemperature;
	const times = [time];
	const temperatures = [temperature];

	for (const [ramp, target, hold] of steps) {
		// A partially filled editor step can still have a zero ramp.
		const rampSeconds =
			ramp === 0 ? 0 : (Math.abs(target - temperature) / ramp) * 3600;
		const rampEnd = time + rampSeconds;
		time = rampEnd + hold * 60;
		temperature = target;
		times.push(rampEnd, time);
		temperatures.push(target, target);
	}

	const data: PlotData = [times, temperatures];
	return { data, durationSeconds: time - startTime };
}
