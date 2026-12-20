// Port of firmware/test/support/harness.h: the parts of KilnApi that wrap the
// ScheduleRunner, with the climate reduced to two floats. The tests that use
// it are ports of the C++ ones, so keep this in step with harness.h.
import type { Step } from "../../src/schedule-runner";
import { Event, ScheduleRunner } from "../../src/schedule-runner";

export { Event, ScheduleRunner, type Step } from "../../src/schedule-runner";
export { ThermalModel } from "../../src/thermal-model";

export class Kiln {
	runner = new ScheduleRunner();
	// Writes go through Math.fround so they hold a 32-bit float, like the C++
	#current = 20;
	#target = 0;
	// set where update() turns the kiln off
	shutDown = false;

	get currentTemperature(): number {
		return this.#current;
	}
	set currentTemperature(value: number) {
		this.#current = Math.fround(value);
	}
	get targetTemperature(): number {
		return this.#target;
	}
	set targetTemperature(value: number) {
		this.#target = Math.fround(value);
	}

	resetProgress(): void {
		this.runner.reset();
		this.targetTemperature = 0;
	}

	start(steps: Step[]): void {
		this.resetProgress();
		this.targetTemperature = this.currentTemperature;
		this.runner.start(steps, this.targetTemperature);
	}

	// KilnApi::handle_resume_request() once the firing may resume
	resume(
		steps: Step[],
		startTemperature: number,
		step: number,
		holdLeft: number
	): void {
		this.resetProgress();
		this.targetTemperature = this.currentTemperature;
		this.runner.resume(steps, startTemperature, step, holdLeft);
	}

	// the hold seconds KilnApi::checkpoint_() saves
	holdToSave(): number {
		const hold =
			this.runner.remainingHold < 0
				? this.runner.resumedHold
				: this.runner.remainingHold;
		return Math.max(hold, 0);
	}

	update(): Event {
		if (!this.runner.running) {
			return Event.NONE;
		}
		const { event, target } = this.runner.tick(
			this.currentTemperature,
			this.targetTemperature
		);
		if (event === Event.FINISHED) {
			this.resetProgress();
			this.shutDown = true;
			return event;
		}
		this.targetTemperature = target;
		return event;
	}
}
