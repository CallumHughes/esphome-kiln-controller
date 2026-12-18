// Port of firmware/test/simulation/firing_simulation_test.cpp: whole firings,
// the thermal model driving the runner one second at a time, with the target
// path checked against the schedule. Same case names (test/parity.test.ts).
import { expect, it } from "vitest";
import { Event, Kiln, type Step, ThermalModel } from "./support/harness";

interface StepRecord {
	startedAt: number;
	holdStartedAt: number;
	endedAt: number;
	// kiln temperature on the tick the step's target was reached
	temperatureAtTarget: number;
}

interface Firing {
	steps: StepRecord[];
	finishedAt: number;
	// most the kiln lagged behind the target while ramping
	maxRampLag: number;
}

function fire(
	schedule: Step[],
	startTemperature: number,
	model: ThermalModel,
	maxTicks: number,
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

	for (let t = 1; t <= maxTicks; t++) {
		const step = kiln.runner.currentStep;
		const before = kiln.targetTemperature;
		const event = kiln.update();

		if (event === Event.FINISHED) {
			expect(step).toBe(schedule.length);
			expect(kiln.shutDown).toBe(true);
			firing.finishedAt = t;
			expect(failures).toEqual([]);
			return firing;
		}
		expect(step).toBeLessThan(schedule.length);

		const s = schedule[step] as Step;
		const record = firing.steps[step] as StepRecord;
		const rampFrom =
			step === 0
				? kiln.runner.startTemperature
				: (schedule[step - 1] as Step)[1];
		const target = s[1];
		const heating = target >= rampFrom;
		const after = kiln.targetTemperature;

		// never steps by more than the ramp allows, never goes the wrong way,
		// and never passes the step target
		check(Math.abs(after - before) <= s[0] / 3600 + 1e-3, "ramp rate", t);
		if (heating) {
			check(after >= before && after <= target, "heating direction", t);
		} else {
			check(after <= before && after >= target, "cooling direction", t);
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
				Math.abs(after - kiln.currentTemperature),
			);
		}

		kiln.currentTemperature = model.step(
			kiln.currentTemperature,
			kiln.targetTemperature,
		);
	}
	expect(failures).toEqual([]);
	return firing;
}

it("a glaze firing follows its schedule through the thermal model", () => {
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
			Math.trunc(rampSeconds * 0.998) + holdSeconds - 1,
		);
		// and with a kiln that keeps up, it doesn't take much longer
		expect(took, `step ${i}`).toBeLessThanOrEqual(
			rampSeconds + holdSeconds + 120,
		);

		// the kiln had reached the target, from the right side
		if (target >= rampFrom) {
			expect(step.temperatureAtTarget).toBeGreaterThanOrEqual(target);
		} else {
			expect(step.temperatureAtTarget).toBeLessThanOrEqual(target);
		}

		if (holdSeconds > 0) {
			expect(step.endedAt - step.holdStartedAt + 1).toBe(holdSeconds);
		} else {
			expect(step.holdStartedAt).toBe(-1);
		}
	});
	// the bang-bang model keeps within a degree of these ramps
	expect(firing.maxRampLag).toBeLessThan(1);
	// shuts off the tick after the last step
	expect(firing.finishedAt).toBe(
		(firing.steps.at(-1) as StepRecord).endedAt + 1,
	);
});

it("a ramp faster than the kiln can heat waits for the kiln", () => {
	// 9999 °C/h is far beyond the model's ~1500 °C/h at room temperature
	const firing = fire([[9999, 800, 0]], 20, new ThermalModel(), 24 * 3600);

	expect(firing.finishedAt).toBeGreaterThan(0);
	const rampSeconds = Math.trunc((780 * 3600) / 9999);
	const step = firing.steps[0] as StepRecord;
	// the target got there long before the kiln did
	expect(step.endedAt).toBeGreaterThan(rampSeconds * 3);
	expect(step.temperatureAtTarget).toBeGreaterThanOrEqual(800);
});

it("starting a firing in a hot kiln cools to the first target", () => {
	const firing = fire([[200, 400, 5]], 650, new ThermalModel(), 24 * 3600);

	expect(firing.finishedAt).toBeGreaterThan(0);
	const step = firing.steps[0] as StepRecord;
	expect(step.temperatureAtTarget).toBeLessThanOrEqual(400);
	expect(step.endedAt).toBeGreaterThanOrEqual(
		Math.trunc((250 * 3600) / 200) + 5 * 60 - 1,
	);
});
