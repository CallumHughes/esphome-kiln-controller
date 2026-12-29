// The simulated device: what KilnApi (firmware/components/kiln_api/kiln_api.cpp)
// does around the ScheduleRunner, with the PID climate replaced by a mode, a
// target and the thermal model. Keep it in step with kiln_api.cpp and
// kiln_api_http.cpp.
import type {
	ERROR_REASONS,
	FiringRecord,
	KilnState,
	ResetReason,
} from "@esphome-kiln-controller/contract";
import { stepsHash } from "@esphome-kiln-controller/contract/steps-hash";
import type { TraceFlash } from "./firing-recorder";
import { FiringRecorder, fromTenths, toTenths } from "./firing-recorder";
import type { RecoveryLimits } from "./firing-recovery";
import { checkRecovery, DEFAULT_RECOVERY_LIMITS } from "./firing-recovery";
import type { FiringOutcome, FiringSnapshot } from "./firing-store";
import { FiringStore, firingPeak, traced } from "./firing-store";
import type { Step } from "./schedule-runner";
import { Event, ScheduleRunner } from "./schedule-runner";
import { ThermalModel } from "./thermal-model";

// seconds between checkpoints while firing (CHECKPOINT_INTERVAL in kiln_api.cpp)
export const CHECKPOINT_INTERVAL = 60;
// seconds a reading stays usable (TemperatureReading::TIMEOUT_US)
export const READING_TIMEOUT = 30;

type ResumeRefusal =
	| typeof ERROR_REASONS.recoveryNone
	| typeof ERROR_REASONS.recoveryChanged
	| typeof ERROR_REASONS.recoveryUnavailable;

const f32 = Math.fround;

export type LogLevel = "E" | "W" | "I" | "D";
export type LogListener = (level: LogLevel, message: string) => void;

export type ClimateMode = "OFF" | "HEAT";

export interface SimulatedKilnOptions {
	limits?: RecoveryLimits;
	model?: ThermalModel;
	// Unix epoch at simulator start. Return 0 to act as if NTP never synced.
	now?: () => number;
	readyTemperature?: number;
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
	runner = new ScheduleRunner();
	readonly model: ThermalModel;
	// climate.current_temperature / target_temperature / mode
	currentTemperature: number;
	targetTemperature = 0;
	mode: ClimateMode = "OFF";
	// the sensor publishes nothing, so currentTemperature keeps its last value
	sensorSilent: boolean = false as boolean;
	// seconds without a usable reading
	#readingAge = 0;

	scheduleName = "";
	startedAt = 0;

	// the firing checkpoint, which survives powerCut() like flash
	readonly store = new FiringStore();
	// the measured trace's chunks, which survive powerCut() too
	readonly #traceFlash: TraceFlash = new Map();
	#recorder: FiringRecorder;
	readonly limits: RecoveryLimits;
	resetReason: ResetReason = "power_on";
	// the running firing's id in the store
	#firingId = 0;
	#resumes = 0;
	#peak = 0;
	#checkpointCountdown = 0;
	// Simulated seconds since startup, including time without power.
	#clockOffset = 0;
	#stoppedAt: number | null = null;
	readonly #readyTemperature: number;

	#pendingModeChange = false;
	#pendingMode: ClimateMode = "OFF";
	#pendingModeCountdown = 0;
	readonly #now: () => number;
	readonly #listeners = new Set<LogListener>();

	constructor({
		readyTemperature = 50,
		model = new ThermalModel(),
		temperature = model.ambient,
		now,
		limits = DEFAULT_RECOVERY_LIMITS,
	}: SimulatedKilnOptions = {}) {
		this.#readyTemperature = readyTemperature;
		this.model = model;
		this.currentTemperature = f32(temperature);
		const epoch = Math.floor(Date.now() / 1000);
		this.#now = now ?? (() => epoch);
		this.limits = limits;
		this.store.load();
		this.#recorder = this.#newRecorder();
	}

	#newRecorder(): FiringRecorder {
		return new FiringRecorder(
			this.#traceFlash,
			this.#readyTemperature,
			(message) => this.log("W", message)
		);
	}

	// unix seconds, or 0 while the clock isn't synced (now() returns 0)
	now(): number {
		const base = this.#now();
		return base ? base + this.#clockOffset : 0;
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

	// KilnApi::fresh_reading_()
	freshReading(): number {
		return this.#readingAge < READING_TIMEOUT
			? this.currentTemperature
			: Number.NaN;
	}

	// what GET /kiln/state reports for an interrupted firing
	#recovery(): KilnState["recovery"] {
		const firing = this.store.interrupted;
		if (!firing) {
			return null;
		}
		const check = checkRecovery(
			firing,
			this.now(),
			this.freshReading(),
			this.limits
		);
		const { snapshot, progress } = firing;
		return {
			id: snapshot.id,
			schedule: {
				name: snapshot.name,
				steps: snapshot.steps.map((s) => [s[0], s[1], s[2]]),
			},
			started_at: snapshot.startedAt,
			start_temperature: snapshot.startTemperature,
			checkpoint: progress && {
				step: progress.step,
				phase: progress.phase,
				hold_remaining: progress.holdRemaining,
				target_temperature: float32ForJson(progress.targetTemperature),
				temperature: float32ForJson(progress.temperature),
				saved_at: progress.savedAt,
			},
			offline_seconds: check.offlineSeconds,
			reset_reason: this.resetReason,
			eligible: check.reasons.length === 0,
			reasons: check.reasons,
		} as KilnState["recovery"];
	}

	get recoveryPending(): boolean {
		return this.store.interrupted !== null;
	}

	#recentSummary() {
		const { summary } = this.store;
		if (!summary) {
			return null;
		}
		const { endedAt, peakTemperature, outcome } = summary.end;
		if (outcome === "discarded" || (this.#stoppedAt === null && !endedAt)) {
			return null;
		}
		const age =
			this.#stoppedAt === null
				? this.now() - endedAt
				: this.#clockOffset - this.#stoppedAt;
		return age < 0 || age >= 86_400
			? null
			: { snapshot: summary.snapshot, endedAt, peakTemperature, outcome };
	}

	#lastFiring(): KilnState["last_firing"] {
		const summary = this.#recentSummary();
		if (!summary) {
			return null;
		}
		const { snapshot, endedAt, peakTemperature, outcome } = summary;
		return {
			id: snapshot.id,
			schedule: {
				name: snapshot.name,
				steps_hash: stepsHash(snapshot.steps),
			},
			started_at: snapshot.startedAt,
			start_temperature: snapshot.startTemperature,
			ended_at: endedAt,
			peak_temperature: float32ForJson(peakTemperature),
			outcome,
		};
	}

	// The firing GET /kiln/firing serves: the running one, else the interrupted
	// one, else the last while /kiln/state reports it. Only the last has an end.
	#recordedFiring() {
		if (this.runner.running) {
			const snapshot: FiringSnapshot = {
				id: this.#firingId,
				name: this.scheduleName,
				steps: [...this.runner.steps],
				startedAt: this.startedAt,
				startTemperature: this.runner.startTemperature,
			};
			return { snapshot, end: null };
		}
		const { interrupted } = this.store;
		if (interrupted) {
			return { snapshot: interrupted.snapshot, end: null };
		}
		const last = this.#recentSummary();
		return last && { snapshot: last.snapshot, end: last };
	}

	// GET /kiln/firing, or null when no firing is recorded
	firingRecord(since: number): FiringRecord | null {
		const recorded = this.#recordedFiring();
		if (!recorded) {
			return null;
		}
		const { snapshot: firing, end } = recorded;
		const { interval, samples, cooling, more } = this.#recorder.trace(
			traced(firing),
			since
		);
		return {
			id: firing.id,
			schedule: {
				name: firing.name,
				steps: firing.steps.map((s) => [s[0], s[1], s[2]]),
			},
			started_at: firing.startedAt,
			start_temperature: firing.startTemperature,
			outcome: end?.outcome ?? null,
			ended_at: end?.endedAt ?? null,
			// rounded as the samples are
			peak_temperature: end && fromTenths(toTenths(end.peakTemperature)),
			interval_s: interval,
			samples,
			cooling: cooling && {
				started_after_s: cooling.startedAfter,
				interval_s: cooling.interval,
				samples: cooling.samples,
			},
			more,
		};
	}

	#openingPhase(recent: boolean) {
		const reading = this.freshReading();
		if (this.mode !== "OFF" || !Number.isFinite(reading)) {
			return "unknown";
		}
		if (reading > this.#readyTemperature) {
			return "cooling";
		}
		return recent ? "ready" : "idle";
	}

	// GET /kiln/state, in write_state()'s key order
	state(): KilnState {
		const idle = !(this.runner.running || this.recoveryPending);
		const last = idle ? this.#lastFiring() : null;
		const phase = this.#openingPhase(Boolean(last));
		const temperature = this.runner.running
			? this.currentTemperature
			: this.freshReading();
		return {
			id: this.runner.running ? this.#firingId : 0,
			step: this.runner.currentStep,
			running: this.runner.running,
			started_at: this.startedAt,
			start_temperature: this.runner.startTemperature,
			// ArduinoJson writes NaN as null
			temperature: Number.isNaN(temperature)
				? null
				: float32ForJson(temperature),
			target_temperature: float32ForJson(this.targetTemperature),
			schedule: {
				name: this.scheduleName,
				steps_hash: stepsHash(this.runner.steps),
			},
			last_firing: last,
			opening: idle
				? {
						phase,
						ready_temperature: this.#readyTemperature,
						valid_for_ms:
							phase === "unknown"
								? 0
								: (READING_TIMEOUT - this.#readingAge) * 1000,
					}
				: null,
			recovery: this.#recovery(),
		} as KilnState;
	}

	// KilnApi::checkpoint_()
	#checkpoint(): void {
		const step = this.runner.currentStep;
		if (
			!this.store.recorded(this.#firingId) ||
			Number.isNaN(this.currentTemperature) ||
			step >= this.runner.steps.length
		) {
			return;
		}
		this.#checkpointCountdown = CHECKPOINT_INTERVAL;
		const hold =
			this.runner.remainingHold < 0
				? this.runner.resumedHold
				: this.runner.remainingHold;
		this.store.checkpoint({
			id: this.#firingId,
			step,
			phase: hold > 0 ? "hold" : "ramp",
			holdRemaining: Math.max(hold, 0),
			targetTemperature: this.targetTemperature,
			temperature: this.currentTemperature,
			peakTemperature: this.#peak,
			savedAt: this.now(),
			resumes: this.#resumes,
		});
	}

	// KilnApi::end_firing_()
	#endFiring(id: number, outcome: FiringOutcome): void {
		if (id) {
			this.#stoppedAt = this.#clockOffset;
			this.#recorder.end(this.#clockOffset, this.freshReading());
			this.#peak = firingPeak(this.#peak, this.currentTemperature);
			this.store.end(id, outcome, this.now(), this.#peak);
		}
	}

	// KilnApi::reset_progress()
	resetProgress(): void {
		this.#firingId = 0;
		this.#resumes = 0;
		this.runner.reset();
		this.scheduleName = "";
		this.startedAt = 0;
		this.#pendingModeChange = false;
		this.#pendingModeCountdown = 0;
		this.targetTemperature = 0;
	}

	// POST /kiln/schedule once the request is valid (handle_schedule_request)
	startSchedule(name: string, steps: readonly Step[]): void {
		this.resetProgress();
		// start the ramp from where the kiln is
		this.targetTemperature = this.currentTemperature;
		this.runner.start(steps, this.targetTemperature);
		this.scheduleName = name;
		this.log(
			"I",
			`Starting schedule ${name}: ${steps.length} steps, from ${this.currentTemperature.toFixed(1)} °C`
		);
		this.startedAt = this.now();
		this.#peak = this.currentTemperature;
		const snapshot = {
			name,
			startedAt: this.startedAt,
			startTemperature: this.runner.startTemperature,
			steps: this.runner.steps.map((s) => [s[0], s[1], s[2]] as const),
		};
		this.#firingId = this.store.begin(snapshot);
		this.#recorder.begin(
			traced({ ...snapshot, id: this.#firingId }),
			this.#clockOffset,
			this.currentTemperature,
			{ persist: this.store.recorded(this.#firingId) }
		);
		this.#checkpoint();
		this.#pendingMode = "HEAT";
		this.#pendingModeCountdown = 2;
		this.#pendingModeChange = true;
	}

	// POST /kiln/schedule/cancel (handle_cancel_request). Also discards an
	// interrupted firing awaiting review.
	cancel(): void {
		this.log(
			"I",
			this.runner.running
				? `Cancelled schedule ${this.scheduleName}, turning heater off`
				: "Cancel requested with no firing running, turning heater off"
		);
		const ended = this.#firingId;
		this.resetProgress();
		this.#pendingMode = "OFF";
		this.#pendingModeChange = true;
		this.#endFiring(ended, "cancelled");
		const firing = this.store.interrupted;
		if (firing) {
			this.log("I", `Discarded interrupted firing ${firing.snapshot.id}`);
			this.store.end(
				firing.snapshot.id,
				"discarded",
				this.now(),
				firing.progress?.peakTemperature ?? 0
			);
			this.#recorder.discard(traced(firing.snapshot));
		}
	}

	// KilnApi::fault_shutdown()
	faultShutdown(reason: string): void {
		let ended = 0;
		const wasRunning = this.runner.running;
		if (wasRunning) {
			this.log(
				"W",
				`Fault: ${reason}. Cancelled schedule ${this.scheduleName}, heater off`
			);
			ended = this.#firingId;
			this.resetProgress();
		} else if (this.pendingModeChange) {
			this.#pendingModeChange = false;
			this.#pendingModeCountdown = 0;
		}
		if (this.mode !== "OFF") {
			if (!wasRunning) {
				this.log("W", `Fault: ${reason}. Heater off`);
			}
			this.mode = "OFF";
		}
		this.#endFiring(ended, "fault");
	}

	// POST /kiln/recovery/resume once the body is valid
	// (handle_resume_request): undefined when accepted, else the refusal
	resume(id: number): ResumeRefusal | undefined {
		const firing = this.store.interrupted;
		if (!firing) {
			return "no interrupted firing";
		}
		if (firing.snapshot.id !== id) {
			return "interrupted firing has changed";
		}
		const current = this.freshReading();
		const now = this.now();
		const check = checkRecovery(firing, now, current, this.limits);
		if (
			check.reasons.length > 0 ||
			!firing.progress ||
			!this.store.resume(id, now, current)
		) {
			return "recovery not available";
		}
		const { progress, snapshot } = firing;
		this.resetProgress();
		this.targetTemperature = current;
		this.runner.resume(
			snapshot.steps,
			snapshot.startTemperature,
			progress.step,
			progress.phase === "hold" ? progress.holdRemaining : -1
		);
		this.scheduleName = snapshot.name;
		this.startedAt = snapshot.startedAt;
		this.#firingId = id;
		this.#resumes = progress.resumes + 1;
		this.#peak = firingPeak(progress.peakTemperature, current);
		this.#recorder.resume(
			{
				...traced(snapshot),
				resumes: this.#resumes,
				savedAt: progress.savedAt,
			},
			this.#clockOffset,
			now
		);
		this.log(
			"I",
			`Resuming schedule ${snapshot.name} at step ${progress.step + 1}/${snapshot.steps.length}, from ${this.currentTemperature.toFixed(1)} °C`
		);
		this.#checkpointCountdown = CHECKPOINT_INTERVAL;
		this.#pendingMode = "HEAT";
		this.#pendingModeCountdown = 2;
		this.#pendingModeChange = true;
		return undefined;
	}

	// The power is off for `seconds`: RAM is lost, the kiln cools with the
	// heater off and the clock runs on, then the controller boots again
	// (KilnApi::setup()). The firing records and the trace chunks survive, as
	// flash does.
	powerCut(seconds: number, resetReason: ResetReason = "power_on"): void {
		this.log("W", `Power cut for ${seconds} s`);
		if (!Number.isNaN(this.currentTemperature)) {
			for (let i = 0; i < seconds; i += 1) {
				this.currentTemperature = this.model.step(
					this.currentTemperature,
					0,
					false
				);
			}
		}
		this.#clockOffset += seconds;
		this.#readingAge = this.sensorSilent ? READING_TIMEOUT : 0;
		this.#stoppedAt = null;
		this.resetProgress();
		this.runner = new ScheduleRunner();
		this.mode = "OFF";
		this.resetReason = resetReason;
		this.store.load();
		const firing = this.store.interrupted;
		this.#loadTrace(firing?.snapshot);
		if (firing) {
			this.log(
				"W",
				`Firing ${firing.snapshot.name} was interrupted (reset reason: ${resetReason}). Heater off until it's resumed or discarded`
			);
		}
	}

	// The recorder at boot: the interrupted firing's trace, else the last one's.
	#loadTrace(interrupted: FiringSnapshot | undefined): void {
		this.#recorder = this.#newRecorder();
		const { summary } = this.store;
		if (interrupted) {
			this.#recorder.load({ ...traced(interrupted), resumes: null });
		} else if (summary && summary.end.outcome !== "discarded") {
			this.#recorder.load({
				...traced(summary.snapshot),
				endedAt: summary.end.endedAt,
				resumes: summary.resumes,
			});
		}
	}

	// KilnApi::update(): the 1 s control loop, then the recorder, which runs
	// whatever the loop did and can't change it. Uptime is only compared with
	// itself, so the simulator's clock offset does. The model publishes a
	// reading every tick unless sensorSilent is set.
	update(): Event {
		if (
			this.#readingAge >= READING_TIMEOUT &&
			(this.runner.running || this.mode !== "OFF")
		) {
			this.faultShutdown("no temperature reading for 30 s");
		}
		const event = this.#control();
		this.#recorder.service(this.#clockOffset, this.now(), this.freshReading());
		return event;
	}

	#control(): Event {
		// the heater stays off while an interrupted firing awaits review
		if (this.recoveryPending) {
			if (this.mode !== "OFF") {
				this.log("W", "Heater kept off: firing end or recovery pending");
				this.mode = "OFF";
			}
			return Event.NONE;
		}
		const current = this.currentTemperature;
		if (this.runner.running) {
			this.#peak = firingPeak(this.#peak, current);
		}
		if (this.pendingModeChange) {
			if (this.#pendingModeCountdown > 0) {
				this.#pendingModeCountdown -= 1;
				return Event.NONE;
			}
			this.#pendingModeChange = false;
			this.mode = this.#pendingMode;
			return Event.NONE;
		}
		if (!this.runner.running) {
			return Event.NONE;
		}

		const step = this.runner.currentStep;
		const steps = this.runner.steps.length;
		const { event, target } = this.runner.tick(current, this.targetTemperature);

		if (event === Event.FINISHED) {
			this.log(
				"I",
				`Schedule ${this.scheduleName} finished at ${current.toFixed(1)} °C, heater off`
			);
			const ended = this.#firingId;
			this.resetProgress();
			this.mode = "OFF";
			this.#endFiring(ended, "completed");
			return event;
		}

		if (event === Event.HOLD_STARTED) {
			// the tick that starts a hold also counts its first second
			const hold = this.runner.remainingHold + 1;
			this.log(
				"I",
				`Step ${step + 1}/${steps} reached ${current.toFixed(1)} °C, holding for ${Math.floor(hold / 3600)}h ${Math.floor((hold % 3600) / 60)}m ${hold % 60}s`
			);
		} else if (
			event === Event.STEP_ADVANCED &&
			this.runner.currentStep < steps
		) {
			// the last step is left to FINISHED, on the next tick
			this.log(
				"I",
				`Step ${step + 1}/${steps} done at ${current.toFixed(1)} °C`
			);
		}

		if (target !== this.targetTemperature) {
			this.targetTemperature = target;
		}
		// as `event != NONE || --countdown <= 0` in kiln_api.cpp
		if (event === Event.NONE) {
			this.#checkpointCountdown -= 1;
		}
		if (event !== Event.NONE || this.#checkpointCountdown <= 0) {
			this.#checkpoint();
		}
		return event;
	}

	// One second of device time: the control loop, then the kiln's physics.
	tick(): Event {
		const event = this.update();
		const published = !(
			this.sensorSilent || Number.isNaN(this.currentTemperature)
		);
		this.#readingAge = published ? 0 : this.#readingAge + 1;
		if (published) {
			this.currentTemperature = this.model.step(
				this.currentTemperature,
				this.targetTemperature,
				this.mode === "HEAT"
			);
		}
		this.#clockOffset += 1;
		return event;
	}
}
