// TypeScript port of ScheduleRunner (firmware/components/kiln_api/schedule_runner.*).
//
// Keep it in step with the C++: same branches, same order, same float maths.
// The firmware works in 32-bit floats, so every float result goes through
// Math.fround to round the way the device does. test/schedule-runner.test.ts
// ports firmware/test/unit, case for case, and checks the case names match.
import { ERROR_REASONS, LIMITS } from "@esphome-kiln-controller/contract";

// one schedule step: [ramp °C per hour, target °C, hold minutes]
export type Step = readonly [ramp: number, target: number, hold: number];

export const Event = {
	// nothing changed apart from (possibly) the target temperature
	NONE: "NONE",
	// currentStep moved on. It can now equal steps.length: the next tick then
	// returns FINISHED.
	STEP_ADVANCED: "STEP_ADVANCED",
	// the step's target was reached and its hold has begun
	HOLD_STARTED: "HOLD_STARTED",
	// every step is done: turn the kiln off and reset()
	FINISHED: "FINISHED",
} as const;
export type Event = (typeof Event)[keyof typeof Event];

const f32 = Math.fround;

// C's lroundf: halves round away from zero (Math.round rounds them up).
export function lroundf(x: number): number {
	return Math.sign(x) * Math.round(Math.abs(x));
}

export class ScheduleRunner {
	#steps: Step[] = [];
	#currentStep = 0;
	#remainingHold = -1;
	#startTemperature = 0;

	// Reason one step is rejected, or undefined if it's accepted.
	static validateStep(
		ramp: number,
		target: number,
		hold: number
	): string | undefined {
		if (ramp < LIMITS.ramp.min || ramp > LIMITS.ramp.max) {
			return ERROR_REASONS.ramp;
		}
		if (target < LIMITS.target.min || target > LIMITS.target.max) {
			return ERROR_REASONS.target;
		}
		if (hold < LIMITS.hold.min || hold > LIMITS.hold.max) {
			return ERROR_REASONS.hold;
		}
		return undefined;
	}

	// Reason the steps are rejected, or undefined if they're accepted.
	static validate(steps: readonly Step[]): string | undefined {
		if (steps.length === 0) {
			return ERROR_REASONS.emptySchedule;
		}
		for (const [ramp, target, hold] of steps) {
			const reason = ScheduleRunner.validateStep(ramp, target, hold);
			if (reason) {
				return reason;
			}
		}
		return undefined;
	}

	// Load validated steps. The first step ramps from currentTemp, rounded to
	// the nearest degree. The caller must also set the controller's target
	// temperature to currentTemp before the first tick.
	start(steps: readonly Step[], currentTemp: number): void {
		this.reset();
		this.#startTemperature = lroundf(currentTemp);
		this.#steps = steps.map((s) => [s[0], s[1], s[2]] as const);
	}

	// Forget the schedule. startTemperature keeps its value, as on the device.
	reset(): void {
		this.#steps = [];
		this.#currentStep = 0;
		this.#remainingHold = -1;
	}

	get running(): boolean {
		return this.#steps.length > 0;
	}
	get steps(): readonly Step[] {
		return this.#steps;
	}
	get currentStep(): number {
		return this.#currentStep;
	}
	// seconds of hold left, or -1 when not holding
	get remainingHold(): number {
		return this.#remainingHold;
	}
	get startTemperature(): number {
		return this.#startTemperature;
	}

	// Advance one second. The C++ updates target_temp in place; here the new
	// target comes back with the event and equals targetTemp when unchanged.
	// See schedule_runner.cpp for what this pins: a reaching tick writes the
	// step target, hold ticks leave it alone, and an N-minute hold lasts N * 60
	// ticks.
	tick(
		currentTemp: number,
		targetTemp: number
	): { event: Event; target: number } {
		const unchanged = (result: Event) => ({
			event: result,
			target: targetTemp,
		});
		if (this.#steps.length === 0) {
			return unchanged(Event.NONE);
		}

		// all steps done
		if (this.#currentStep >= this.#steps.length) {
			return unchanged(Event.FINISHED);
		}

		const [ramp, target, hold] = this.#steps[this.#currentStep] as Step;
		let rampCalculated = f32(ramp / 3600);
		const rampStart =
			this.#currentStep === 0
				? this.#startTemperature
				: (this.#steps[this.#currentStep - 1] as Step)[1];
		const heatingStep = target >= rampStart;

		if (!heatingStep) {
			rampCalculated = -rampCalculated;
		}

		let newTarget = f32(targetTemp + rampCalculated);
		// when overshoot, just set target
		if (
			(heatingStep && newTarget >= target) ||
			(!heatingStep && newTarget <= target)
		) {
			newTarget = target;
		}

		let event: Event = Event.NONE;

		// check if target from step reached; the ramp must have got there too,
		// so a kiln that's already hot doesn't cut the step short
		let written = targetTemp;
		if (
			this.#remainingHold < 0 &&
			((heatingStep && currentTemp >= target && target === newTarget) ||
				(!heatingStep && currentTemp <= target && target === newTarget))
		) {
			// newTarget is clamped to the step target here. Write it before
			// returning, or a fast ramp would hold (or carry on) up to one tick's
			// ramp short.
			written = newTarget;
			if (hold > 0) {
				this.#remainingHold = hold * 60;
				event = Event.HOLD_STARTED;
			} else {
				this.#currentStep += 1;
				return { event: Event.STEP_ADVANCED, target: written };
			}
		}

		if (this.#remainingHold === 1) {
			this.#remainingHold = -1;
			this.#currentStep += 1;
			return { event: Event.STEP_ADVANCED, target: written };
		}
		if (this.#remainingHold > 1) {
			this.#remainingHold -= 1;
			return { event, target: written };
		}

		return { event, target: newTarget };
	}
}
