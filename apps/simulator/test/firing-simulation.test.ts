// Port of firmware/test/simulation/firing_simulation_test.cpp: whole firings,
// the thermal model driving the runner one second at a time, with the target
// path checked against the schedule. Same case names (test/parity.test.ts).
import { expect, test } from "vitest";
import type { Step } from "./support/harness";
import { Event, Kiln, ThermalModel } from "./support/harness";

interface StepRecord {
	endedAt: number;
	holdStartedAt: number;
	startedAt: number;
	// kiln temperature on the tick the step's target was reached
	temperatureAtTarget: number;
}

interface Firing {
	finishedAt: number;
	// ticks spent holding, each checked to be at the step target
	holdTicks: number;
	// most the kiln lagged behind the target while ramping
	maxRampLag: number;
	steps: StepRecord[];
}

function fire(
	schedule: Step[],
	startTemperature: number,
	model: ThermalModel,
	maxTicks: number
): Firing {
	const kiln = new Kiln();
	kiln.currentTemperature = startTemperature;
	kiln.start(schedule);

	const firing: Firing = {
		steps: schedule.map(() => ({
			startedAt: -1,
			holdStartedAt: -1,
			endedAt: -1,
			temperatureAtTarget: Number.NaN,
		})),
		finishedAt: -1,
		holdTicks: 0,
		maxRampLag: 0,
	};
	(firing.steps[0] as StepRecord).startedAt = 0;

	// Collect failures instead of calling expect() per tick: a firing is
	// tens of thousands of ticks.
	const failures: string[] = [];
	const check = (ok: boolean, what: string, t: number) => {
		if (!ok && failures.length < 10) {
			failures.push(`t=${t}: ${what}`);
		}
	};

	for (let t = 1; t <= maxTicks; t += 1) {
		const step = kiln.runner.currentStep;
		const before = kiln.targetTemperature;
		const event = kiln.update();

		if (event === Event.FINISHED) {
			check(step === schedule.length, "finished before all steps", t);
			check(kiln.shutDown, "kiln still on", t);
			firing.finishedAt = t;
			break;
		}
		if (step >= schedule.length) {
			throw new Error(`No step ${step} at t=${t}`);
		}

		const [ramp, target] = schedule[step] as Step;
		const record = firing.steps[step] as StepRecord;
		const rampFrom =
			step === 0
				? kiln.runner.startTemperature
				: (schedule[step - 1] as Step)[1];
		const heating = target >= rampFrom;
		const after = kiln.targetTemperature;

		// never steps by more than the ramp allows, never goes the wrong way,
		// and never passes the step target
		check(Math.abs(after - before) <= ramp / 3600 + 1e-3, "ramp rate", t);
		if (heating) {
			check(after >= before && after <= target, "heating direction", t);
		} else {
			check(after <= before && after >= target, "cooling direction", t);
		}

		// from the tick a step reaches its target (hold or not) to the end of
		// its hold, the controller's target is exactly the step target
		if (kiln.runner.remainingHold >= 0 || event === Event.STEP_ADVANCED) {
			check(after === target, `target ${after} is not ${target}`, t);
		}
		if (kiln.runner.remainingHold >= 0) {
			firing.holdTicks += 1;
		}

		if (
			event === Event.HOLD_STARTED ||
			(event === Event.STEP_ADVANCED && record.holdStartedAt < 0)
		) {
			record.temperatureAtTarget = kiln.currentTemperature;
		}
		if (event === Event.HOLD_STARTED) {
			record.holdStartedAt = t;
		}
		if (event === Event.STEP_ADVANCED) {
			record.endedAt = t;
			const next = firing.steps[step + 1];
			if (next) {
				next.startedAt = t;
			}
		}
		if (kiln.runner.remainingHold < 0 && after !== target) {
			firing.maxRampLag = Math.max(
				firing.maxRampLag,
				Math.abs(after - kiln.currentTemperature)
			);
		}

		kiln.currentTemperature = model.step(
			kiln.currentTemperature,
			kiln.targetTemperature
		);
	}
	if (failures.length) {
		throw new Error(failures.join("\n"));
	}
	return firing;
}

test("a glaze firing follows its schedule through the thermal model", () => {
	// slow to 600, faster to 1000 with a 10 minute hold, controlled cool to 700
	const schedule: Step[] = [
		[100, 600, 0],
		[150, 1000, 10],
		[300, 700, 0],
	];
	const firing = fire(schedule, 20, new ThermalModel(), 24 * 3600);

	expect(firing.finishedAt).toBeGreaterThan(0);
	schedule.forEach(([ramp, target, holdMinutes], i) => {
		const step = firing.steps[i] as StepRecord;
		expect(step.endedAt, `step ${i}`).toBeGreaterThan(step.startedAt);

		// The step can't end before its ramp has had time to run. Float
		// rounding near 1000 °C lets the ramp run up to 0.2% fast.
		const rampFrom = i === 0 ? 20 : (schedule[i - 1] as Step)[1];
		const rampSeconds = Math.trunc((Math.abs(target - rampFrom) * 3600) / ramp);
		const holdSeconds = holdMinutes * 60;
		const took = step.endedAt - step.startedAt;
		expect(took, `step ${i}`).toBeGreaterThanOrEqual(
			Math.trunc(rampSeconds * 0.998) + holdSeconds - 1
		);
		// and with a kiln that keeps up, it doesn't take much longer
		expect(took, `step ${i}`).toBeLessThanOrEqual(
			rampSeconds + holdSeconds + 120
		);

		// the kiln had reached the target, from the right side
		const direction = target >= rampFrom ? 1 : -1;
		expect(
			direction * (step.temperatureAtTarget - target)
		).toBeGreaterThanOrEqual(0);
		const expectedHoldStart =
			holdSeconds > 0 ? step.endedAt - holdSeconds + 1 : -1;
		expect(step.holdStartedAt).toBe(expectedHoldStart);
	});
	// the bang-bang model keeps within a degree of these ramps
	expect(firing.maxRampLag).toBeLessThan(1);
	// shuts off the tick after the last step
	expect(firing.finishedAt).toBe(
		(firing.steps.at(-1) as StepRecord).endedAt + 1
	);
});

test("a ramp faster than the kiln can heat waits for the kiln", () => {
	// 9999 °C/h is far beyond the model's ~1500 °C/h at room temperature
	const firing = fire([[9999, 800, 0]], 20, new ThermalModel(), 24 * 3600);

	expect(firing.finishedAt).toBeGreaterThan(0);
	const rampSeconds = Math.trunc((780 * 3600) / 9999);
	const step = firing.steps[0] as StepRecord;
	// the target got there long before the kiln did
	expect(step.endedAt).toBeGreaterThan(rampSeconds * 3);
	expect(step.temperatureAtTarget).toBeGreaterThanOrEqual(800);
});

test("holds after ramps the kiln keeps up with soak at the step target", () => {
	// Per-tick ramps that don't land on the targets exactly (600 °C/h is
	// 0.1667 °C a tick), slow enough that the kiln reaches the target on the
	// tick the ramp does: the case where the old code held a tick's ramp short.
	// A ramp faster than the kiln has its target clamped long before.
	const schedule: Step[] = [
		[600, 300, 5],
		[700, 500, 3],
		[300, 450, 2],
	];
	const firing = fire(schedule, 20, new ThermalModel(), 24 * 3600);

	expect(firing.finishedAt).toBeGreaterThan(0);
	// fire() checks the target on each of these ticks; the last tick of each
	// hold has already moved remainingHold back to -1
	expect(firing.holdTicks).toBe((5 + 3 + 2) * 60 - 3);
});

test("starting a firing in a hot kiln cools to the first target", () => {
	const firing = fire([[200, 400, 5]], 650, new ThermalModel(), 24 * 3600);

	expect(firing.finishedAt).toBeGreaterThan(0);
	const step = firing.steps[0] as StepRecord;
	expect(step.temperatureAtTarget).toBeLessThanOrEqual(400);
	expect(step.endedAt).toBeGreaterThanOrEqual(
		Math.trunc((250 * 3600) / 200) + 5 * 60 - 1
	);
});
