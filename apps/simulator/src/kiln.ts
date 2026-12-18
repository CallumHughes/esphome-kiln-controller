// The simulated device: what KilnApi (firmware/components/kiln_api/kiln_api.cpp)
// does around the ScheduleRunner, with the PID climate replaced by a mode, a
// target and the thermal model. Keep it in step with kiln_api.cpp and
// kiln_api_http.cpp.
import type { KilnState } from "@esphome-kiln-controller/contract";
import type { Step } from "./schedule-runner";
import { Event, ScheduleRunner } from "./schedule-runner";
import { ThermalModel } from "./thermal-model";

const f32 = Math.fround;

// the firmware's log tag (kiln_api.h)
export const LOG_TAG = "kiln_api_0.2.2";

export type LogLevel = "E" | "W" | "I" | "D";
export type LogListener = (level: LogLevel, message: string) => void;

export type ClimateMode = "OFF" | "HEAT";

export interface SimulatedKilnOptions {
	model?: ThermalModel;
	// unix seconds, for started_at. Return 0 to act as if NTP never synced.
	now?: () => number;
	// starting kiln temperature in °C; NaN is a sensor with no reading yet
	temperature?: number;
}

// The shortest decimal that reads back as the same 32-bit float, so the JSON
// shows 28.330833 rather than the double 28.33083152770996, close to what
// ArduinoJson writes for a float.
function float32ForJson(x: number): number {
	for (let p = 1; p < 9; p += 1) {
		const shorter = Number(x.toPrecision(p));
		if (f32(shorter) === x) {
			return shorter;
		}
	}
	return x;
}

export class SimulatedKiln {
	readonly runner = new ScheduleRunner();
	readonly model: ThermalModel;
	// climate.current_temperature / target_temperature / mode
	currentTemperature: number;
	targetTemperature = 0;
	mode: ClimateMode = "OFF";

	scheduleName = "";
	startedAt = 0;
	// bumped on every state change, for the ETag header
	stateEtag = 0;

	#pendingModeChange = false;
	#pendingMode: ClimateMode = "OFF";
	#pendingModeCountdown = 0;
	readonly #now: () => number;
	readonly #listeners = new Set<LogListener>();

	constructor({
		model = new ThermalModel(),
		temperature = model.ambient,
		now = () => Math.floor(Date.now() / 1000),
	}: SimulatedKilnOptions = {}) {
		this.model = model;
		this.currentTemperature = f32(temperature);
		this.#now = now;
	}

	onLog(listener: LogListener): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	log(level: LogLevel, message: string): void {
		for (const listener of this.#listeners) {
			listener(level, message);
		}
	}

	get pendingModeChange(): boolean {
		return this.#pendingModeChange;
	}

	// GET /kiln/state, in write_state()'s key order
	state(): KilnState {
		return {
			step: this.runner.currentStep,
			running: this.runner.running,
			started_at: this.startedAt,
			start_temperature: this.runner.startTemperature,
			// ArduinoJson writes NaN as null
			temperature: Number.isNaN(this.currentTemperature)
				? null
				: float32ForJson(this.currentTemperature),
			target_temperature: float32ForJson(this.targetTemperature),
			schedule: {
				name: this.scheduleName,
				steps: this.runner.steps.map((s) => [s[0], s[1], s[2]]),
			},
		} as KilnState;
	}

	// KilnApi::reset_progress()
	resetProgress(): void {
		this.runner.reset();
		this.scheduleName = "";
		this.startedAt = 0;
		this.#pendingModeChange = false;
		this.#pendingModeCountdown = 0;
		this.targetTemperature = 0;
		this.stateEtag += 1;
	}

	// POST /kiln/schedule once the request is valid (handle_schedule_request)
	startSchedule(name: string, steps: readonly Step[]): void {
		this.resetProgress();
		// start the ramp from where the kiln is
		this.targetTemperature = this.currentTemperature;
		this.runner.start(steps, this.targetTemperature);
		this.scheduleName = name;
		this.log("I", `Starting schedule ${name}, heating kiln`);
		this.startedAt = this.#now();
		this.#pendingMode = "HEAT";
		this.#pendingModeCountdown = 2;
		this.#pendingModeChange = true;
	}

	// POST /kiln/schedule/cancel (handle_cancel_request)
	cancel(): void {
		this.log("I", `Cancelled schedule ${this.scheduleName}, shutdown kiln`);
		this.resetProgress();
		this.#pendingMode = "OFF";
		this.#pendingModeChange = true;
	}

	// KilnApi::update(), the 1 s control loop
	update(): Event {
		if (this.pendingModeChange) {
			if (this.#pendingModeCountdown > 0) {
				this.#pendingModeCountdown -= 1;
				return Event.NONE;
			}
			this.log("I", `Applying pending mode change: mode=${this.#pendingMode}`);
			this.#pendingModeChange = false;
			this.mode = this.#pendingMode;
			return Event.NONE;
		}
		if (!this.runner.running) {
			return Event.NONE;
		}

		const step = this.runner.currentStep;
		const current = this.currentTemperature;
		const { event, target } = this.runner.tick(current, this.targetTemperature);

		if (event === Event.FINISHED) {
			this.log(
				"I",
				`Shutdown kiln: current_step=${step} schedule_size=${this.runner.steps.length}`
			);
			this.resetProgress();
			this.mode = "OFF";
			return event;
		}

		this.stateEtag += 1;

		// The device also logs the ramp and the hold countdown at debug level
		// every tick. They're left out here: at SIM_SPEED they'd flood /events.
		if (event === Event.HOLD_STARTED) {
			// the tick that starts a hold also counts its first second
			const hold = this.runner.remainingHold + 1;
			this.log(
				"I",
				`Target reached: step=${step} current_temp=${current.toFixed(2)}`
			);
			this.log(
				"I",
				`Hold started, duration: ${Math.floor(hold / 3600)}h ${Math.floor((hold % 3600) / 60)}m ${hold % 60}s`
			);
		} else if (event === Event.STEP_ADVANCED) {
			if (this.runner.currentStep >= this.runner.steps.length) {
				this.log("I", `Step ${step} done, schedule complete`);
			} else {
				this.log(
					"I",
					`Step ${step} done, moving to step ${this.runner.currentStep}`
				);
			}
		}

		if (target !== this.targetTemperature) {
			this.targetTemperature = target;
		}
		return event;
	}

	// One second of device time: the control loop, then the kiln's physics.
	tick(): Event {
		const event = this.update();
		if (!Number.isNaN(this.currentTemperature)) {
			this.currentTemperature = this.model.step(
				this.currentTemperature,
				this.targetTemperature,
				this.mode === "HEAT"
			);
		}
		return event;
	}
}
