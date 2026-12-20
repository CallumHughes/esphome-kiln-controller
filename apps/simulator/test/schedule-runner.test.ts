// Port of firmware/test/unit/schedule_runner_test.cpp, case for case and with
// the same names (test/parity.test.ts checks the names). Each doctest SUBCASE
// is an `it` that redoes its TEST_CASE's setup, as doctest does.
// ramp 3600 °C/h is 1 °C per tick, which keeps the float maths exact.
import { describe, expect, it, test } from "vitest";
import type { Step } from "./support/harness";
import { Event, Kiln, ScheduleRunner } from "./support/harness";

// tick n times at a fixed kiln temperature, checking nothing happens
function tickQuietly(kiln: Kiln, n: number) {
	for (let i = 0; i < n; i += 1) {
		const event = kiln.update();
		if (event !== Event.NONE) {
			throw new Error(`Unexpected ${event} on tick ${i + 1}`);
		}
	}
}

test("an idle runner does nothing", () => {
	const kiln = new Kiln();
	kiln.targetTemperature = 55;
	expect(kiln.runner.running).toBe(false);
	expect(kiln.update()).toBe(Event.NONE);
	expect(kiln.runner.tick(20, 55)).toEqual({ event: Event.NONE, target: 55 });
});

test("start rounds the start temperature and begins at step 0", () => {
	const kiln = new Kiln();
	kiln.currentTemperature = 20.5;
	kiln.start([[3600, 100, 0]]);
	expect(kiln.runner.running).toBe(true);
	expect(kiln.runner.startTemperature).toBe(21);
	expect(kiln.runner.currentStep).toBe(0);
	expect(kiln.runner.remainingHold).toBe(-1);
	// the ramp starts from the unrounded temperature
	expect(kiln.targetTemperature).toBe(20.5);

	kiln.currentTemperature = 20.4;
	kiln.start([[3600, 100, 0]]);
	expect(kiln.runner.startTemperature).toBe(20);
});

describe("heating ramp", () => {
	function setup() {
		const kiln = new Kiln();
		kiln.currentTemperature = 20;
		kiln.start([[3600, 30, 0]]);
		return kiln;
	}

	it("target climbs by ramp/3600 per tick up to the step target", () => {
		const kiln = setup();
		for (let expected = 21; expected <= 30; expected += 1) {
			expect(kiln.update()).toBe(Event.NONE);
			expect(kiln.targetTemperature).toBe(expected);
		}
		// the kiln hasn't caught up yet: wait at the target
		tickQuietly(kiln, 100);
		expect(kiln.targetTemperature).toBe(30);
		expect(kiln.runner.currentStep).toBe(0);

		kiln.currentTemperature = 30;
		expect(kiln.update()).toBe(Event.STEP_ADVANCED);
		expect(kiln.runner.currentStep).toBe(1);
	});

	it("a kiln already past the target doesn't cut the ramp short", () => {
		const kiln = setup();
		kiln.currentTemperature = 500;
		for (let expected = 21; expected <= 29; expected += 1) {
			expect(kiln.update()).toBe(Event.NONE);
			expect(kiln.targetTemperature).toBe(expected);
		}
		// the ramp reaches the target on this tick, so the step is done
		expect(kiln.update()).toBe(Event.STEP_ADVANCED);
		// and that tick writes the step target
		expect(kiln.targetTemperature).toBe(30);
	});
});

test("cooling ramp", () => {
	const kiln = new Kiln();
	kiln.currentTemperature = 500;
	kiln.start([
		[3600, 600, 0],
		[3600, 590, 0],
	]);
	// step 0 heats, then step 1 cools from step 0's target
	for (let i = 0; i < 100; i += 1) {
		kiln.update();
	}
	kiln.currentTemperature = 600;
	expect(kiln.update()).toBe(Event.STEP_ADVANCED);
	expect(kiln.targetTemperature).toBe(600);

	for (let expected = 599; expected >= 590; expected -= 1) {
		expect(kiln.update()).toBe(Event.NONE);
		expect(kiln.targetTemperature).toBe(expected);
	}
	// still too hot to finish the step
	tickQuietly(kiln, 50);
	expect(kiln.targetTemperature).toBe(590);
	kiln.currentTemperature = 590;
	expect(kiln.update()).toBe(Event.STEP_ADVANCED);
});

describe("first step ramp direction follows the start temperature", () => {
	it("starting below the first target heats", () => {
		const kiln = new Kiln();
		kiln.currentTemperature = 100;
		kiln.start([[3600, 200, 0]]);
		kiln.update();
		expect(kiln.targetTemperature).toBe(101);
	});

	it("starting above the first target cools", () => {
		const kiln = new Kiln();
		kiln.currentTemperature = 300;
		kiln.start([[3600, 200, 0]]);
		kiln.update();
		expect(kiln.targetTemperature).toBe(299);
		// reaching the target from above ends the step
		for (let i = 0; i < 99; i += 1) {
			kiln.update();
		}
		expect(kiln.targetTemperature).toBe(200);
		kiln.currentTemperature = 200;
		expect(kiln.update()).toBe(Event.STEP_ADVANCED);
	});

	it("starting at the first target counts as heating and finishes at once", () => {
		const kiln = new Kiln();
		kiln.currentTemperature = 200;
		kiln.start([[3600, 200, 0]]);
		expect(kiln.update()).toBe(Event.STEP_ADVANCED);
	});

	it("the rounded start temperature decides, not the raw one", () => {
		// 199.6 rounds to 200, which is >= the target, so this is a heating step
		// even though the kiln is below it; the target is clamped straight to 200
		const kiln = new Kiln();
		kiln.currentTemperature = 199.6;
		kiln.start([[3600, 200, 0]]);
		expect(kiln.update()).toBe(Event.NONE);
		expect(kiln.targetTemperature).toBe(200);
	});
});

describe("overshoot clamps the target to the step target", () => {
	it("heating", () => {
		const kiln = new Kiln();
		kiln.currentTemperature = 20;
		kiln.start([[9999, 30, 0]]);
		let previous = kiln.targetTemperature;
		for (let i = 0; i < 10; i += 1) {
			kiln.update();
			expect(kiln.targetTemperature).toBeLessThanOrEqual(30);
			expect(kiln.targetTemperature).toBeGreaterThanOrEqual(previous);
			previous = kiln.targetTemperature;
		}
		expect(kiln.targetTemperature).toBe(30);
	});

	it("cooling", () => {
		const kiln = new Kiln();
		kiln.currentTemperature = 40;
		kiln.start([[9999, 30, 0]]);
		let previous = kiln.targetTemperature;
		for (let i = 0; i < 10; i += 1) {
			kiln.update();
			expect(kiln.targetTemperature).toBeGreaterThanOrEqual(30);
			expect(kiln.targetTemperature).toBeLessThanOrEqual(previous);
			previous = kiln.targetTemperature;
		}
		expect(kiln.targetTemperature).toBe(30);
	});
});

test("hold counts down, then the next step starts", () => {
	const kiln = new Kiln();
	kiln.currentTemperature = 20;
	kiln.start([
		[3600, 25, 2],
		[3600, 27, 0],
	]);
	tickQuietly(kiln, 5);
	expect(kiln.targetTemperature).toBe(25);

	kiln.currentTemperature = 25;
	expect(kiln.update()).toBe(Event.HOLD_STARTED);
	// the starting tick counts as the first second of the hold
	expect(kiln.runner.remainingHold).toBe(2 * 60 - 1);

	// the kiln cooling off mid-hold doesn't stop the clock
	kiln.currentTemperature = 10;
	for (let i = 0; i < 2 * 60 - 2; i += 1) {
		expect(kiln.update()).toBe(Event.NONE);
		expect(kiln.targetTemperature).toBe(25);
	}
	expect(kiln.runner.remainingHold).toBe(1);
	// 120th tick of the hold
	expect(kiln.update()).toBe(Event.STEP_ADVANCED);
	expect(kiln.runner.currentStep).toBe(1);
	expect(kiln.runner.remainingHold).toBe(-1);

	// step 1 ramps on from step 0's target
	kiln.update();
	expect(kiln.targetTemperature).toBe(26);
});

test("a hold runs at the step target, even after a fast ramp", () => {
	// 9999 °C/h is ~2.78 °C per tick: the ramp is at 28.33 when the next tick
	// clamps to 30 and starts the hold. That tick writes 30, and the whole hold
	// runs there (issue #19: it used to stay at 28.33).
	const kiln = new Kiln();
	kiln.currentTemperature = 20;
	kiln.start([[9999, 30, 1]]);
	kiln.currentTemperature = 30;
	tickQuietly(kiln, 3);
	expect(kiln.targetTemperature).toBeCloseTo(20 + (3 * 9999) / 3600, 4);
	expect(kiln.update()).toBe(Event.HOLD_STARTED);
	expect(kiln.targetTemperature).toBe(30);
	for (let i = 0; i < 60 - 2; i += 1) {
		expect(kiln.update()).toBe(Event.NONE);
		expect(kiln.targetTemperature).toBe(30);
	}
	expect(kiln.update()).toBe(Event.STEP_ADVANCED);
	expect(kiln.targetTemperature).toBe(30);
});

test("a zero-hold step snaps to its target before the next step ramps on", () => {
	const kiln = new Kiln();
	kiln.currentTemperature = 20;
	kiln.start([
		[9999, 30, 0],
		[3600, 40, 0],
	]);
	kiln.currentTemperature = 30;
	tickQuietly(kiln, 3);
	expect(kiln.targetTemperature).toBeLessThan(30);
	expect(kiln.update()).toBe(Event.STEP_ADVANCED);
	expect(kiln.targetTemperature).toBe(30);
	// step 1 ramps on from step 0's target, not from the last ramp value
	expect(kiln.update()).toBe(Event.NONE);
	expect(kiln.targetTemperature).toBe(31);
});

test("zero-hold steps advance straight away", () => {
	const kiln = new Kiln();
	kiln.currentTemperature = 20;
	kiln.start([
		[3600, 22, 0],
		[3600, 24, 0],
		[3600, 26, 0],
	]);
	// let the kiln track the target exactly
	let advances = 0;
	for (let i = 0; i < 20 && kiln.runner.currentStep < 3; i += 1) {
		const event = kiln.update();
		if (event === Event.STEP_ADVANCED) {
			advances += 1;
		}
		expect(event).not.toBe(Event.HOLD_STARTED);
		kiln.currentTemperature = kiln.targetTemperature;
	}
	expect(advances).toBe(3);
	expect(kiln.runner.currentStep).toBe(3);
	expect(kiln.runner.remainingHold).toBe(-1);
});

describe("finishing the last step", () => {
	it.each([
		{ name: "after a hold", hold: 1, firstEvent: Event.HOLD_STARTED },
		{ name: "without a hold", hold: 0, firstEvent: Event.STEP_ADVANCED },
	])("$name", ({ hold, firstEvent }) => {
		const kiln = new Kiln();
		kiln.currentTemperature = 20;
		kiln.start([[3600, 21, hold]]);
		kiln.currentTemperature = 21;
		const first = kiln.update();
		expect(first).toBe(firstEvent);
		let last = first;
		if (hold) {
			tickQuietly(kiln, 58);
			last = kiln.update();
		}
		expect(last).toBe(Event.STEP_ADVANCED);
		// still running for one more tick: /kiln/state shows step == steps.length
		expect(kiln.runner.running).toBe(true);
		expect(kiln.runner.currentStep).toBe(1);
		expect(kiln.shutDown).toBe(false);

		expect(kiln.update()).toBe(Event.FINISHED);
		expect(kiln.shutDown).toBe(true);
		expect(kiln.runner.running).toBe(false);
		expect(kiln.runner.currentStep).toBe(0);
		expect(kiln.targetTemperature).toBe(0);
		// kept, as /kiln/state has always reported it after a firing
		expect(kiln.runner.startTemperature).toBe(20);

		expect(kiln.update()).toBe(Event.NONE);
	});
});

test("the runner keeps returning FINISHED until reset", () => {
	const runner = new ScheduleRunner();
	runner.start([[3600, 21, 0]], 20);
	// the reaching tick writes the step target; FINISHED leaves it alone
	expect(runner.tick(21, 20)).toEqual({
		event: Event.STEP_ADVANCED,
		target: 21,
	});
	expect(runner.tick(21, 21)).toEqual({ event: Event.FINISHED, target: 21 });
	expect(runner.tick(21, 21)).toEqual({ event: Event.FINISHED, target: 21 });
	runner.reset();
	expect(runner.tick(21, 20).event).toBe(Event.NONE);
});

test("start replaces a running schedule", () => {
	const kiln = new Kiln();
	kiln.currentTemperature = 20;
	kiln.start([
		[3600, 21, 5],
		[3600, 30, 0],
	]);
	kiln.currentTemperature = 21;
	expect(kiln.update()).toBe(Event.HOLD_STARTED);
	kiln.start([[3600, 50, 0]]);
	expect(kiln.runner.currentStep).toBe(0);
	expect(kiln.runner.remainingHold).toBe(-1);
	expect(kiln.runner.steps).toHaveLength(1);
	expect(kiln.targetTemperature).toBe(21);
});

test("resume carries on a heating ramp from where the kiln is", () => {
	const kiln = new Kiln();
	kiln.currentTemperature = 30;
	// interrupted at step 1 of 2; the kiln cooled to 30 while it was off
	kiln.resume(
		[
			[3600, 40, 0],
			[3600, 50, 0],
		],
		20,
		1,
		-1
	);
	expect(kiln.runner.running).toBe(true);
	expect(kiln.runner.currentStep).toBe(1);
	expect(kiln.runner.remainingHold).toBe(-1);
	expect(kiln.runner.resumedHold).toBe(-1);
	expect(kiln.runner.startTemperature).toBe(20);
	expect(kiln.targetTemperature).toBe(30);
	// ramps at the step's rate from the reading, not from where it was cut off
	expect(kiln.update()).toBe(Event.NONE);
	expect(kiln.targetTemperature).toBe(31);
});

describe("resume carries on a cooling ramp from where the kiln is", () => {
	it("still above the target, it ramps down from the reading", () => {
		const kiln = new Kiln();
		kiln.currentTemperature = 70;
		kiln.resume(
			[
				[3600, 80, 0],
				[3600, 60, 0],
			],
			20,
			1,
			-1
		);
		expect(kiln.update()).toBe(Event.NONE);
		expect(kiln.targetTemperature).toBe(69);
	});

	it("already below the target, the step ends at once", () => {
		const kiln = new Kiln();
		kiln.currentTemperature = 50;
		kiln.resume(
			[
				[3600, 80, 0],
				[3600, 60, 0],
				[3600, 70, 0],
			],
			20,
			1,
			-1
		);
		expect(kiln.update()).toBe(Event.STEP_ADVANCED);
		expect(kiln.runner.currentStep).toBe(2);
		expect(kiln.targetTemperature).toBe(60);
	});
});

test("resume climbs back to a hold's target, then holds for what was left", () => {
	const kiln = new Kiln();
	kiln.currentTemperature = 20;
	// a 5 minute hold at 25 with 90 s left; the kiln cooled to 20
	kiln.resume([[3600, 25, 5]], 20, 0, 90);
	expect(kiln.runner.resumedHold).toBe(90);
	expect(kiln.holdToSave()).toBe(90);
	for (let expected = 21; expected <= 25; expected += 1) {
		expect(kiln.update()).toBe(Event.NONE);
		expect(kiln.targetTemperature).toBe(expected);
	}
	// a checkpoint taken on the way back up keeps what's left of the hold
	expect(kiln.holdToSave()).toBe(90);
	kiln.currentTemperature = 25;
	expect(kiln.update()).toBe(Event.HOLD_STARTED);
	expect(kiln.runner.resumedHold).toBe(-1);
	expect(kiln.runner.remainingHold).toBe(90 - 1);
	tickQuietly(kiln, 90 - 2);
	expect(kiln.update()).toBe(Event.STEP_ADVANCED);
	expect(kiln.holdToSave()).toBe(0);
});

test("a resumed hold starts at once in a kiln still at its target", () => {
	const kiln = new Kiln();
	kiln.currentTemperature = 25;
	kiln.resume(
		[
			[3600, 20, 0],
			[3600, 25, 2],
		],
		20,
		1,
		30
	);
	expect(kiln.update()).toBe(Event.HOLD_STARTED);
	expect(kiln.targetTemperature).toBe(25);
	expect(kiln.runner.remainingHold).toBe(30 - 1);
});

describe("a resumed hold returns to target independently of the original ramp direction", () => {
	it.each([
		{
			name: "reheat after a cooling step",
			previous: 900,
			current: 750,
			first: 751,
		},
		{
			name: "cool after a heating step",
			previous: 700,
			current: 850,
			first: 849,
		},
	])("$name", ({ previous, current, first }) => {
		const kiln = new Kiln();
		kiln.currentTemperature = current;
		kiln.resume(
			[
				[3600, previous, 0],
				[3600, 800, 2],
			],
			20,
			1,
			30
		);
		expect(kiln.update()).toBe(Event.NONE);
		expect(kiln.targetTemperature).toBe(first);
		tickQuietly(kiln, 60);
		expect(kiln.targetTemperature).toBe(800);
		expect(kiln.holdToSave()).toBe(30);
		kiln.currentTemperature = 800;
		expect(kiln.update()).toBe(Event.HOLD_STARTED);
		expect(kiln.runner.remainingHold).toBe(29);
		tickQuietly(kiln, 28);
		expect(kiln.update()).toBe(Event.STEP_ADVANCED);
	});
});

test("only the resumed step gets the shortened hold", () => {
	const kiln = new Kiln();
	kiln.currentTemperature = 25;
	kiln.resume(
		[
			[3600, 25, 1],
			[3600, 26, 1],
		],
		20,
		0,
		2
	);
	expect(kiln.update()).toBe(Event.HOLD_STARTED);
	expect(kiln.update()).toBe(Event.STEP_ADVANCED);
	kiln.currentTemperature = 26;
	expect(kiln.update()).toBe(Event.HOLD_STARTED);
	expect(kiln.runner.remainingHold).toBe(60 - 1);
});

test("resume at the last step finishes the schedule", () => {
	const kiln = new Kiln();
	kiln.currentTemperature = 30;
	kiln.resume(
		[
			[3600, 20, 0],
			[3600, 30, 0],
		],
		20,
		1,
		-1
	);
	expect(kiln.update()).toBe(Event.STEP_ADVANCED);
	expect(kiln.update()).toBe(Event.FINISHED);
	expect(kiln.shutDown).toBe(true);
});

test("reset forgets a resumed hold", () => {
	const runner = new ScheduleRunner();
	runner.resume([[3600, 25, 5]], 20, 0, 90);
	runner.reset();
	expect(runner.resumedHold).toBe(-1);
	runner.start([[3600, 21, 1]], 21);
	expect(runner.tick(21, 21).event).toBe(Event.HOLD_STARTED);
	expect(runner.remainingHold).toBe(60 - 1);
});

describe("validation limits", () => {
	const reason = (steps: Step[]) => ScheduleRunner.validate(steps) ?? "";
	const ramp = "ramp must be between 1 and 9999 (deg/h)";
	const target = "target temperature must be between 1 and 1400";
	const hold = "hold must be between 0 and 43200 minutes";

	it("limits", () => {
		expect(reason([])).toBe("schedule must not be empty");

		expect(reason([[0, 100, 0]])).toBe(ramp);
		expect(reason([[-1, 100, 0]])).toBe(ramp);
		expect(reason([[1, 100, 0]])).toBe("");
		expect(reason([[9999, 100, 0]])).toBe("");
		expect(reason([[10_000, 100, 0]])).toBe(ramp);

		expect(reason([[100, 0, 0]])).toBe(target);
		expect(reason([[100, -5, 0]])).toBe(target);
		expect(reason([[100, 1, 0]])).toBe("");
		expect(reason([[100, 1400, 0]])).toBe("");
		expect(reason([[100, 1401, 0]])).toBe(target);

		expect(reason([[100, 100, -1]])).toBe(hold);
		expect(reason([[100, 100, 0]])).toBe("");
		expect(reason([[100, 100, 43_200]])).toBe("");
		expect(reason([[100, 100, 43_201]])).toBe(hold);
	});

	it("the first bad value wins: ramp, then target, then hold, step by step", () => {
		expect(reason([[0, 0, -1]])).toBe(ramp);
		expect(reason([[100, 0, -1]])).toBe(target);
		expect(
			reason([
				[100, 100, 0],
				[100, 0, 0],
				[0, 100, 0],
			])
		).toBe(target);
	});

	it("validate_step agrees", () => {
		expect(ScheduleRunner.validateStep(0, 100, 0)).toBe(ramp);
		expect(ScheduleRunner.validateStep(1, 1, 0)).toBeUndefined();
	});
});
