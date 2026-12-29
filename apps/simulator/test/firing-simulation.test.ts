// Port of firmware/test/simulation/firing_simulation_test.cpp: whole firings,
// the thermal model driving the runner one second at a time, with the target
// path checked against the schedule. Same case names (test/parity.test.ts).
import { describe, expect, it, test } from "vitest";
import { DEFAULT_RECOVERY_LIMITS } from "../src/firing-recovery";
import type { FiringOutcome } from "../src/firing-store";
import {
	CHECKPOINT_INTERVAL,
	READING_TIMEOUT,
	SimulatedKiln,
} from "../src/kiln";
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

// ---- power cuts: SimulatedKiln plays Controller (support/controller.h in the
// firmware tests), running the checkpoints, review and resume around the
// same kiln ----

// 600 °C/h to 300 with a 10 minute hold, then a controlled cool to 200
const RECOVERY_SCHEDULE: Step[] = [
	[600, 300, 10],
	[300, 200, 0],
];
const MAX_TICKS = 24 * 3600;
const START = 1_797_600_000;

function recoverable(
	options: ConstructorParameters<typeof SimulatedKiln>[0] = {}
) {
	const kiln = new SimulatedKiln({ now: () => START, ...options });
	kiln.startSchedule("test", RECOVERY_SCHEDULE);
	return kiln;
}

// tick until `done` or the firing finishes; the ticks it took
function runUntil(kiln: SimulatedKiln, done: () => boolean): number {
	for (let t = 1; t <= MAX_TICKS; t += 1) {
		if (kiln.tick() === Event.FINISHED || done()) {
			return t;
		}
	}
	throw new Error("ran out of ticks");
}

function runToEnd(kiln: SimulatedKiln): number {
	let finished = false;
	return runUntil(kiln, () => {
		finished = finished || !kiln.runner.running;
		return finished;
	});
}

function interruptedId(kiln: SimulatedKiln): number {
	return kiln.store.interrupted?.snapshot.id ?? 0;
}

function review(kiln: SimulatedKiln) {
	return kiln.state().recovery;
}

// cut the power, then resume as the operator would after checking the
// review. What the review offered, and what resuming did.
function cutAndResume(kiln: SimulatedKiln, seconds: number) {
	kiln.powerCut(seconds);
	const heatingAfterBoot = kiln.mode !== "OFF";
	const eligible = review(kiln)?.eligible;
	const refusal = kiln.resume(interruptedId(kiln));
	return {
		heatingAfterBoot,
		eligible,
		refusal,
		heating: kiln.pendingModeChange,
		stillOffered: review(kiln) !== null,
	};
}

const RESUMED = {
	heatingAfterBoot: false,
	eligible: true,
	refusal: undefined,
	heating: true,
	stillOffered: false,
};

test("a power cut during a heating ramp resumes and completes", () => {
	const kiln = recoverable();
	runUntil(kiln, () => kiln.targetTemperature >= 150);
	const before = kiln.currentTemperature;
	expect(cutAndResume(kiln, 120)).toEqual(RESUMED);
	expect(kiln.runner.currentStep).toBe(0);
	// the ramp carries on from where the kiln cooled to
	expect(kiln.targetTemperature).toBeLessThan(before);

	let holdTicks = 0;
	for (let t = 0; t < MAX_TICKS && kiln.runner.running; t += 1) {
		kiln.tick();
		holdTicks += kiln.runner.remainingHold >= 0 ? 1 : 0;
	}
	expect(kiln.runner.running).toBe(false);
	// the hold hadn't begun, so it runs in full (less its last tick, as in fire())
	expect(holdTicks).toBe(10 * 60 - 1);
	expect(kiln.store.lastEnd?.outcome).toBe("completed");
});

test("a power cut during a hold resumes with what was left of the hold", () => {
	const kiln = recoverable();
	runUntil(kiln, () => kiln.runner.remainingHold === 10 * 60 - 300);
	const left = kiln.runner.remainingHold;
	kiln.powerCut(300);
	const firing = kiln.store.interrupted;
	const progress = firing?.progress;
	if (!(firing && progress)) {
		throw new Error("no checkpoint to resume");
	}
	expect(progress.phase).toBe("hold");
	// at most one checkpoint interval of the hold is lost, never gained
	const saved = progress.holdRemaining;
	expect(saved).toBeGreaterThanOrEqual(left);
	expect(saved).toBeLessThanOrEqual(left + CHECKPOINT_INTERVAL);
	// the kiln cooled while the power was off
	expect(kiln.currentTemperature).toBeLessThan(295);

	expect(kiln.resume(firing.snapshot.id)).toBeUndefined();
	// climbs back to the hold's target first, then holds for what was saved
	let climbing = 0;
	let holding = 0;
	let holdStartedAt = -1;
	let temperatureAtHold = Number.NaN;
	for (let t = 0; t < MAX_TICKS && kiln.runner.currentStep === 0; t += 1) {
		const before = kiln.currentTemperature;
		if (kiln.tick() === Event.HOLD_STARTED) {
			holdStartedAt = t;
			temperatureAtHold = before;
		}
		if (holdStartedAt < 0) {
			climbing += 1;
		} else {
			holding += 1;
		}
	}
	expect(temperatureAtHold).toBeGreaterThanOrEqual(300);
	expect(climbing).toBeGreaterThan(60);
	expect(holding).toBe(saved);
	expect(runToEnd(kiln)).toBeGreaterThan(0);
	expect(kiln.store.lastEnd?.outcome).toBe("completed");
});

test("a power cut during a cooling ramp resumes and completes", () => {
	const kiln = recoverable();
	runUntil(
		kiln,
		() => kiln.runner.currentStep === 1 && kiln.targetTemperature <= 260
	);
	expect(cutAndResume(kiln, 600)).toEqual(RESUMED);
	expect(kiln.runner.currentStep).toBe(1);
	expect(kiln.targetTemperature).toBe(kiln.currentTemperature);
	expect(runToEnd(kiln)).toBeGreaterThan(0);
	expect(kiln.store.lastEnd?.outcome).toBe("completed");
});

test("simulated seconds before a cut and during review count toward max_outage", () => {
	const kiln = new SimulatedKiln({
		limits: { ...DEFAULT_RECOVERY_LIMITS, maxOutage: 3600 },
	});
	kiln.startSchedule("test", RECOVERY_SCHEDULE);
	for (let i = 0; i < 10; i += 1) {
		kiln.tick();
	}
	kiln.powerCut(20);
	expect(review(kiln)?.offline_seconds).toBe(30);
	for (let i = 0; i < 3570; i += 1) {
		kiln.tick();
	}
	expect(review(kiln)?.offline_seconds).toBe(3600);
	expect(review(kiln)?.eligible).toBe(true);
	kiln.tick();
	expect(review(kiln)?.reasons).toEqual(["outage_too_long"]);
	expect(kiln.resume(interruptedId(kiln))).toBe("recovery not available");
});

test("an outage longer than max_outage can't be resumed", () => {
	const limits = { ...DEFAULT_RECOVERY_LIMITS, maxTemperatureDrop: 1400 };
	const kiln = recoverable({ limits });
	runUntil(kiln, () => kiln.runner.remainingHold > 0);
	kiln.powerCut(limits.maxOutage + 120);
	expect(review(kiln)?.reasons).toEqual(["outage_too_long"]);
	expect(kiln.resume(interruptedId(kiln))).toBe("recovery not available");
	expect(kiln.mode).toBe("OFF");
	// discard it, and a new firing can start
	kiln.cancel();
	expect(review(kiln)).toBeNull();
	expect(kiln.store.lastEnd?.outcome).toBe("discarded");
	kiln.startSchedule("test", RECOVERY_SCHEDULE);
	expect(kiln.runner.running).toBe(true);
});

test("a second reset after resuming can't be resumed", () => {
	const kiln = recoverable();
	runUntil(kiln, () => kiln.targetTemperature >= 100);
	expect(cutAndResume(kiln, 30)).toEqual(RESUMED);
	runUntil(kiln, () => kiln.targetTemperature >= 150);
	kiln.powerCut(30);
	expect(review(kiln)?.reasons).toEqual(["repeated_resets"]);
	expect(kiln.resume(interruptedId(kiln))).toBe("recovery not available");
});

describe("the firing peak includes resume and the mode countdown", () => {
	it.each([
		["cooling immediately after resume", 508, 510],
		["a higher reading during the countdown", 515, 515],
	] as const)("%s", (_, during, expected) => {
		const kiln = new SimulatedKiln({ temperature: 500, now: () => START });
		kiln.startSchedule("test", [[600, 700, 0]]);
		kiln.powerCut(1);
		kiln.currentTemperature = 510;
		expect(kiln.resume(interruptedId(kiln))).toBeUndefined();
		kiln.currentTemperature = during;
		kiln.update();
		expect(kiln.mode).toBe("OFF");
		kiln.currentTemperature = Number.POSITIVE_INFINITY;
		kiln.update();
		kiln.currentTemperature = 505;
		kiln.cancel();
		expect(kiln.state().last_firing?.peak_temperature).toBe(expected);
		expect(kiln.firingRecord(0)?.peak_temperature).toBe(expected);
	});
});

describe("a firing that ended leaves nothing to recover", () => {
	it.each<[string, FiringOutcome, (kiln: SimulatedKiln) => void]>([
		[
			"completed",
			"completed",
			(kiln) => expect(runToEnd(kiln)).toBeGreaterThan(0),
		],
		["cancelled", "cancelled", (kiln) => kiln.cancel()],
		["fault shutdown", "fault", (kiln) => kiln.faultShutdown("test")],
	])("%s", (_, outcome, end) => {
		const kiln = recoverable();
		runUntil(kiln, () => kiln.targetTemperature >= 100);
		end(kiln);
		kiln.tick();
		expect(kiln.mode).toBe("OFF");
		kiln.powerCut(10);
		expect(review(kiln)).toBeNull();
		expect(kiln.store.lastEnd?.outcome).toBe(outcome);
		expect(kiln.store.lastEnd?.peakTemperature).toBeGreaterThanOrEqual(100);
		expect(kiln.resume(1)).toBe("no interrupted firing");
	});
});

test("without a synced clock a firing can't be resumed", () => {
	let clock = 0;
	const kiln = recoverable({ now: () => clock });
	runUntil(kiln, () => kiln.targetTemperature >= 100);
	kiln.powerCut(30);
	expect(review(kiln)?.reasons).toEqual(["time_unavailable"]);
	// syncing now doesn't help: the checkpoint has no time to compare with
	clock = START;
	expect(review(kiln)?.reasons).toEqual(["time_unavailable"]);
});

test("the heater stays off while a firing awaits review", () => {
	const kiln = recoverable();
	runUntil(kiln, () => kiln.targetTemperature >= 100);
	kiln.powerCut(30);
	const afterBoot = kiln.currentTemperature;
	// something else (Home Assistant) asks for heat; the control loop reverts it
	kiln.mode = "HEAT";
	for (let t = 0; t < 600; t += 1) {
		kiln.tick();
	}
	expect(kiln.mode).toBe("OFF");
	expect(kiln.currentTemperature).toBeLessThan(afterBoot);
	expect(kiln.runner.running).toBe(false);
});

test("a firing ends as a fault when the sensor goes silent", () => {
	const kiln = recoverable();
	runUntil(kiln, () => kiln.targetTemperature >= 100);
	expect(kiln.mode).toBe("HEAT");
	kiln.sensorSilent = true;
	for (let t = 0; t < READING_TIMEOUT; t += 1) {
		kiln.tick();
		expect(kiln.runner.running).toBe(true);
		expect(kiln.mode).toBe("HEAT");
	}
	kiln.tick();
	expect(kiln.runner.running).toBe(false);
	expect(kiln.mode).toBe("OFF");
	expect(kiln.state().last_firing?.outcome).toBe("fault");
	expect(kiln.state().temperature).toBeNull();
	// the reading coming back doesn't start it again
	kiln.sensorSilent = false;
	for (let t = 0; t < 60; t += 1) {
		kiln.tick();
	}
	expect(kiln.mode).toBe("OFF");
	kiln.powerCut(10);
	expect(kiln.recoveryPending).toBe(false);
});

test("a short gap in the readings doesn't end a firing", () => {
	const kiln = recoverable();
	runUntil(kiln, () => kiln.targetTemperature >= 100);
	for (let gap = 0; gap < 3; gap += 1) {
		kiln.sensorSilent = true;
		for (let t = 0; t < READING_TIMEOUT - 1; t += 1) {
			kiln.tick();
		}
		kiln.sensorSilent = false;
		kiln.tick();
	}
	expect(kiln.runner.running).toBe(true);
	expect(kiln.mode).toBe("HEAT");
});

test("heat asked for without a firing stops when the sensor is silent", () => {
	const kiln = new SimulatedKiln();
	kiln.mode = "HEAT";
	kiln.sensorSilent = true;
	for (let t = 0; t <= READING_TIMEOUT; t += 1) {
		kiln.tick();
	}
	expect(kiln.mode).toBe("OFF");
});

test("nothing starts or resumes on an old reading", () => {
	const kiln = recoverable();
	runUntil(kiln, () => kiln.targetTemperature >= 100);
	kiln.powerCut(10);
	kiln.sensorSilent = true;
	for (let t = 0; t < READING_TIMEOUT; t += 1) {
		kiln.tick();
	}
	const { recovery } = kiln.state();
	expect(recovery?.reasons).toEqual(["sensor_not_ready"]);
	expect(kiln.resume(recovery?.id ?? 0)).toBe("recovery not available");
	kiln.cancel();
	// createApp() refuses a start without a reading
	expect(kiln.freshReading()).toBeNaN();
	kiln.sensorSilent = false;
	kiln.tick();
	expect(kiln.freshReading()).not.toBeNaN();
});

test("a new firing is refused until the interrupted one is resumed or discarded", () => {
	// SimulatedKiln.startSchedule() is past the HTTP checks, so this asks
	// the same question createApp() does
	const kiln = recoverable();
	runUntil(kiln, () => kiln.targetTemperature >= 100);
	kiln.powerCut(30);
	expect(kiln.recoveryPending).toBe(true);
	expect(kiln.runner.running).toBe(false);
	// a stale id is refused too
	expect(kiln.resume(interruptedId(kiln) + 1)).toBe(
		"interrupted firing has changed"
	);
	kiln.cancel();
	expect(kiln.recoveryPending).toBe(false);
});

test("a resumed firing keeps its id", () => {
	const kiln = new SimulatedKiln({ now: () => START });
	expect(kiln.state().id).toBe(0);
	kiln.startSchedule("test", RECOVERY_SCHEDULE);
	const { id } = kiln.state();
	expect(id).toBeGreaterThan(0);
	runUntil(kiln, () => kiln.runner.remainingHold >= 0);
	kiln.powerCut(60);
	expect(kiln.state().id).toBe(0);
	expect(interruptedId(kiln)).toBe(id);
	expect(kiln.resume(id)).toBeUndefined();
	expect(kiln.state().id).toBe(id);
	// the resume itself is saved under the same id
	kiln.powerCut(10);
	expect(interruptedId(kiln)).toBe(id);
	expect(kiln.store.interrupted?.progress?.resumes).toBe(1);
	kiln.cancel();
	expect(kiln.state().id).toBe(0);
	expect(kiln.store.lastEnd?.id).toBe(id);
	// the next firing gets a new id
	kiln.startSchedule("test", RECOVERY_SCHEDULE);
	expect(kiln.state().id).toBe(id + 1);
});
