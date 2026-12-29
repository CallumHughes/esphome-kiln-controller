// The JSON contract of the kiln_api HTTP API (firmware/components/kiln_api).
//
// The firmware is written by hand against this: keep it in step with
// firmware/components/kiln_api/json_contract.cpp. firmware/test/contract checks
// that against the fixtures and json-schema/, so a change on one side fails CI.
// After changing a schema, run `pnpm --filter @esphome-kiln-controller/contract
// generate` to refresh json-schema/.
import { z } from "zod";

// Limits enforced by ScheduleRunner::validate_step() (schedule_runner.h).
export const LIMITS = {
	ramp: { min: 1, max: 9999 }, // °C per hour
	target: { min: 1, max: 1400 }, // °C
	hold: { min: 0, max: 43_200 }, // minutes (30 days)
} as const;

// The `reason` strings the firmware sends back, byte for byte (json_contract.cpp
// and schedule_runner.cpp).
export const ERROR_REASONS = {
	endFailed: "could not persist firing stop, retry cancel",
	sensorNotReady: "temperature sensor not ready",
	// POST /kiln/schedule while another schedule runs: cancel it first
	scheduleRunning: "schedule already running",
	invalidBody: "invalid or missing JSON body",
	missingKey: "missing name or schedule key in JSON",
	name: "name must be a string",
	emptySchedule: "schedule must not be empty",
	stepLength: "each step must have exactly 3 values [ramp, target, hold]",
	ramp: "ramp must be between 1 and 9999 (deg/h)",
	target: "target temperature must be between 1 and 1400",
	hold: "hold must be between 0 and 43200 minutes",
	// POST /kiln/schedule while an interrupted firing awaits review: resume
	// or discard (POST /kiln/schedule/cancel) it first
	recoveryPending: "interrupted firing awaiting review",
	// POST /kiln/recovery/resume
	recoveryId: "id must be the interrupted firing's id",
	recoveryNone: "no interrupted firing",
	recoveryChanged: "interrupted firing has changed",
	recoveryUnavailable: "recovery not available",
	// GET /kiln/firing
	firingNone: "no firing recorded",
	firingSince: "since must be a whole number",
} as const;

export type ErrorReason = (typeof ERROR_REASONS)[keyof typeof ERROR_REASONS];

// An integer in [min, max]. Every failure (wrong type, fraction, out of range)
// reports `reason`, so the first issue's message is what the firmware would
// answer: it rejects anything but a whole number in range with the same reason
// (schedule_value() in json_contract.cpp). A whole number written as a float,
// such as 100.0, is accepted on both sides.
function boundedInt(min: number, max: number, reason: string) {
	return z
		.number({ error: reason })
		.int({ error: reason })
		.min(min, { error: reason })
		.max(max, { error: reason });
}

// One schedule step: [ramp °C/h, target °C, hold minutes].
export const ScheduleStep = z.tuple(
	[
		boundedInt(LIMITS.ramp.min, LIMITS.ramp.max, ERROR_REASONS.ramp),
		boundedInt(LIMITS.target.min, LIMITS.target.max, ERROR_REASONS.target),
		boundedInt(LIMITS.hold.min, LIMITS.hold.max, ERROR_REASONS.hold),
	],
	{ error: ERROR_REASONS.stepLength }
);
export type ScheduleStep = z.infer<typeof ScheduleStep>;

// A missing `name` is a missing key; one that's there but not a string
// (null included) has a reason of its own.
const nameError = (iss: { input: unknown }) =>
	iss.input === undefined ? ERROR_REASONS.missingKey : ERROR_REASONS.name;

// Body of POST /kiln/schedule. Not strict: the firmware ignores other keys.
// Issues come out in the order the firmware checks them (`name`, then
// `schedule`, then each value in request order), so scheduleRequestError()
// returns the reason the device would send.
export const ScheduleRequest = z.object(
	{
		name: z.string({ error: nameError }),
		schedule: z
			.array(ScheduleStep, {
				// the firmware reads a non-array `schedule` as an empty one
				error: (iss) =>
					iss.input === undefined
						? ERROR_REASONS.missingKey
						: ERROR_REASONS.emptySchedule,
			})
			.min(1, { error: ERROR_REASONS.emptySchedule }),
	},
	{ error: ERROR_REASONS.missingKey }
);
export type ScheduleRequest = z.infer<typeof ScheduleRequest>;

// The reason the firmware gives for rejecting `body`, or undefined if valid.
export function scheduleRequestError(body: unknown): string | undefined {
	return ScheduleRequest.safeParse(body).error?.issues[0]?.message;
}

// Why an interrupted firing can't be resumed (check_recovery() in
// firing_recovery.cpp), in the order the firmware reports them.
export const RECOVERY_REASONS = [
	// no checkpoint of the firing survived intact
	"checkpoint_damaged",
	// no thermocouple reading
	"sensor_not_ready",
	// the clock isn't synced, or wasn't when the checkpoint was saved
	"time_unavailable",
	// longer offline than the device's max_outage
	"outage_too_long",
	// cooled more than max_temperature_drop since the checkpoint
	"temperature_dropped",
	// warmed more than max_temperature_rise with the heater off
	"temperature_rose",
	// already resumed max_resumes times
	"repeated_resets",
] as const;
export type RecoveryReason = (typeof RECOVERY_REASONS)[number];

// esp_reset_reason(), as reset_reason_name() in firing_recovery.cpp names it.
export const RESET_REASONS = [
	"unknown",
	"power_on",
	"brownout",
	"panic",
	"watchdog",
	"software",
	"external",
] as const;
export type ResetReason = (typeof RESET_REASONS)[number];

const unixSeconds = z.int().min(0).max(4_294_967_295);

const firingSchedule = z.strictObject({
	name: z.string(),
	steps: z.array(ScheduleStep).min(1),
});

// State polls carry a fingerprint of the steps available from /kiln/firing.
const scheduleSummary = z.strictObject({
	name: z.string(),
	steps_hash: z.int().min(0).max(4_294_967_295),
});

// A firing a reset or power cut interrupted, awaiting the operator's review.
// The heater stays off until it's resumed (POST /kiln/recovery/resume) or
// discarded (POST /kiln/schedule/cancel).
export const Recovery = z
	.strictObject({
		// the firing's id, sent back to resume it
		id: z.int().min(1).max(4_294_967_295),
		// copied when the firing started; library edits don't change it
		schedule: firingSchedule,
		// as in KilnState: 0 when NTP wasn't synced
		started_at: unixSeconds,
		start_temperature: z.int(),
		// the last progress saved, or null if none survived intact
		checkpoint: z
			.strictObject({
				step: z.int().nonnegative(),
				// "hold" once the step's hold had begun
				phase: z.enum(["ramp", "hold"]),
				// seconds of hold left; 0 while ramping
				hold_remaining: z
					.int()
					.min(0)
					.max(LIMITS.hold.max * 60),
				target_temperature: z.number(),
				temperature: z.number(),
				// unix seconds; 0 when NTP wasn't synced
				saved_at: unixSeconds,
			})
			.nullable(),
		// seconds since the checkpoint; null without a synced clock
		offline_seconds: unixSeconds.nullable(),
		// why the controller last started
		reset_reason: z.enum(RESET_REASONS),
		// whether POST /kiln/recovery/resume would be accepted now
		eligible: z.boolean(),
		reasons: z.array(z.enum(RECOVERY_REASONS)),
	})
	.refine((r) => r.eligible === (r.reasons.length === 0), {
		error: "eligible must be true exactly when reasons is empty",
	})
	.refine(
		(r) => (r.checkpoint === null) === r.reasons.includes("checkpoint_damaged"),
		{
			error:
				"checkpoint_damaged must be reported exactly when checkpoint is null",
		}
	)
	.refine(
		(r) => r.checkpoint === null || r.checkpoint.step < r.schedule.steps.length,
		{ error: "checkpoint.step must be within schedule.steps" }
	);
export type Recovery = z.infer<typeof Recovery>;

// Body of POST /kiln/recovery/resume: the id of the firing the operator
// reviewed, so a firing that changed in the meantime is refused. Not strict.
export const ResumeRequest = z.object(
	{
		id: z
			.number({ error: ERROR_REASONS.recoveryId })
			.int({ error: ERROR_REASONS.recoveryId })
			.min(1, { error: ERROR_REASONS.recoveryId })
			.max(4_294_967_295, { error: ERROR_REASONS.recoveryId }),
	},
	{ error: ERROR_REASONS.recoveryId }
);
export type ResumeRequest = z.infer<typeof ResumeRequest>;

// How a firing ended.
export const FIRING_OUTCOMES = ["completed", "cancelled", "fault"] as const;
export type FiringOutcome = (typeof FIRING_OUTCOMES)[number];

const firingOutcome = z.enum(FIRING_OUTCOMES);

// Which firing stopped less than 24 hours ago, and how. GET /kiln/firing has
// its details: they're this firing's when all three fields match. If `ended_at`
// is 0, that also relies on the client dropping old copies (decision 2 in
// packages/contract/AGENTS.md).
export const LastFiring = z.strictObject({
	id: z.int().min(1).max(4_294_967_295),
	// unix seconds; 0 when NTP wasn't synced
	ended_at: z.int().nonnegative(),
	outcome: firingOutcome,
});
export type LastFiring = z.infer<typeof LastFiring>;

// The recorder's fixed buffers and starting intervals (firing_recorder.h).
export const FIRING_RECORD_LIMITS = {
	// `interval` in seconds. It doubles each time the samples fill up.
	firing: { samples: 1800, interval: 60 },
	// 24 hours, at an interval that never changes
	cooling: { samples: 720, interval: 120 },
	// Most samples in one reply, firing and cooling together. The device's HTTP
	// server has one task, and a body too big for its socket buffer blocks it on
	// a stalled client, so a longer reply could delay Stop.
	page: { samples: 480 },
} as const;

// Measured °C to 0.1. null: no fresh reading, power off or lost in a reset.
const recordedSamples = z
	.array(z.number().nullable())
	.max(FIRING_RECORD_LIMITS.page.samples);

// Response of GET /kiln/firing?since=<index>: the details and measured
// temperature of the running firing, else the interrupted one awaiting review,
// else the last firing while /kiln/state still reports it. Everything but the
// samples is on every page. An ended firing whose trace is lost still has its
// details, with `samples` empty or all nulls. `since` counts through `samples`
// and then `cooling.samples`, and the reply leaves out that many: past the end
// both are empty. The reply doesn't repeat `since`.
//
// A reply holds at most FIRING_RECORD_LIMITS.page samples, and at least 60
// while `more` is true, so a whole record (2,520 samples) takes at most 42
// replies. If a long schedule leaves no room for 60, the device answers 500.
// While `more` is true, ask again with `since` plus the number of samples
// received. An `interval_s` other than the client's copy, or the previous
// page's, means the samples were thinned: start again from 0.
export const FiringRecord = z
	.strictObject({
		id: z.int().min(1).max(4_294_967_295),
		// copied when the firing started; library edits don't change it
		schedule: firingSchedule,
		// unix seconds; 0 when NTP wasn't synced
		started_at: z.int().nonnegative(),
		start_temperature: z.int(),
		// These three are null while firing or awaiting review.
		outcome: firingOutcome.nullable(),
		// unix seconds; 0 when NTP wasn't synced
		ended_at: z.int().nonnegative().nullable(),
		// highest °C measured, to 0.1 like the samples
		peak_temperature: z.number().nullable(),
		// 60 × 2^n seconds
		interval_s: z
			.int()
			.min(FIRING_RECORD_LIMITS.firing.interval)
			.refine(
				(s) =>
					Number.isInteger(Math.log2(s / FIRING_RECORD_LIMITS.firing.interval)),
				{ error: "interval_s must be 60 doubled any number of times" }
			),
		// sample i is from i × interval_s after the start
		samples: recordedSamples,
		// null while firing or awaiting review, or if how long it ran is unknown.
		// Otherwise on every page, its samples empty until the firing's are done.
		cooling: z
			.strictObject({
				// seconds from the firing's start to its end, when sample 0 was taken
				started_after_s: z.int().min(0),
				// always 120. Bounds, as a JSON Schema `const` isn't checked by
				// firmware/test/contract.
				interval_s: z
					.int()
					.min(FIRING_RECORD_LIMITS.cooling.interval)
					.max(FIRING_RECORD_LIMITS.cooling.interval),
				samples: recordedSamples,
			})
			.nullable(),
		// whether samples remain after these
		more: z.boolean(),
	})
	.refine(
		({ samples, cooling }) =>
			samples.length + (cooling?.samples.length ?? 0) <=
			FIRING_RECORD_LIMITS.page.samples,
		{
			error:
				"a page must hold at most 480 samples, firing and cooling together",
		}
	)
	.refine(
		({ outcome, ended_at, peak_temperature }) =>
			(outcome === null) === (ended_at === null) &&
			(outcome === null) === (peak_temperature === null),
		{ error: "outcome, ended_at and peak_temperature must be null together" }
	)
	.refine(({ outcome, cooling }) => outcome !== null || cooling === null, {
		error: "cooling must be null until the firing has ended",
	});
export type FiringRecord = z.infer<typeof FiringRecord>;

// Response of GET /kiln/state, as built by write_state() in json_contract.cpp.
// Strict: an unknown field is a contract change, not something to ignore.
export const KilnState = z
	.strictObject({
		// the firing's id while running, 0 when idle. The firmware numbers every
		// firing, whether or not it could be saved for recovery. New ids
		// are unique within a boot, and across boots while the controller's firing
		// records work. A resumed firing keeps the id its recovery had, which a
		// newer firing may have used after a failed read at boot.
		id: z.int().min(0).max(4_294_967_295),
		// true while a schedule is loaded
		running: z.boolean(),
		// Index into the firing record's steps. Equals the step count for one
		// tick between finishing the last step and the reset.
		step: z.number().int().nonnegative(),
		// unix seconds when the schedule started; 0 when idle or NTP not synced
		started_at: z.number().int().nonnegative(),
		// rounded sensor temperature when the schedule started; 0 when idle
		start_temperature: z.number().int(),
		// sensor reading in °C. ArduinoJson writes NaN as null, which is what the
		// device sends before the thermocouple has a reading.
		temperature: z.number().nullable(),
		// PID setpoint in °C; 0 after a reset. Not nullable: the firmware only
		// sets it to 0 or to a non-NaN reading, and at boot ESPHome's PID climate
		// restores a saved value through a call that drops NaN, or uses
		// default_target_temperature (see packages/contract/AGENTS.md).
		target_temperature: z.number(),
		// Empty name and zero hash when idle.
		schedule: scheduleSummary,
		// an interrupted firing awaiting review, or null
		recovery: Recovery.nullable(),
		// null while firing or awaiting review, and 24 hours after the end
		last_firing: LastFiring.nullable(),
		// Independent of summary expiry. Null during firing and recovery.
		opening: z
			.strictObject({
				phase: z.enum(["unknown", "cooling", "ready", "idle"]),
				ready_temperature: z.int().min(0).max(1400),
				// Whole milliseconds left before the sensor publication expires.
				valid_for_ms: z.int().min(0).max(30_000),
			})
			.nullable(),
	})
	.refine(
		({ running, recovery, opening, last_firing, temperature }) => {
			if (running || recovery) {
				return opening === null && last_firing === null;
			}
			if (!opening) {
				return false;
			}
			if (opening.phase === "unknown") {
				return opening.valid_for_ms === 0;
			}
			if (temperature === null || opening.valid_for_ms === 0) {
				return false;
			}
			if (temperature > opening.ready_temperature) {
				return opening.phase === "cooling";
			}
			return opening.phase === (last_firing ? "ready" : "idle");
		},
		{ error: "opening status must agree with the firing and temperature" }
	)
	.refine((s) => s.running === s.id > 0, {
		error: "id must be at least 1 exactly while running, and 0 when idle",
	})
	.refine((s) => s.recovery === null || !s.running, {
		error: "recovery must be null while a schedule runs",
	})
	.refine((s) => s.running || (s.schedule.steps_hash === 0 && s.step === 0), {
		error: "steps_hash and step must be zero when idle",
	});
export type KilnState = z.infer<typeof KilnState>;

// 200 from POST /kiln/schedule, POST /kiln/schedule/cancel and
// POST /kiln/recovery/resume.
export const OkResponse = z.strictObject({ status: z.literal("ok") });
export type OkResponse = z.infer<typeof OkResponse>;

// Sent with HTTP 409 (sensor not ready, a schedule already running, an
// interrupted firing awaiting review, or a resume refused), 400 (body not
// delivered whole), 422 (invalid schedule or resume request) or 500 (could
// not persist a stop). GET /kiln/firing sends 404 (no firing recorded) and 422
// (invalid `since`). `reason` is one of ERROR_REASONS today, but clients
// should show any string they get, whatever the status.
export const ErrorResponse = z.strictObject({
	status: z.literal("error"),
	reason: z.string(),
});
export type ErrorResponse = z.infer<typeof ErrorResponse>;

export const ScheduleResponse = z.discriminatedUnion("status", [
	OkResponse,
	ErrorResponse,
]);
export type ScheduleResponse = z.infer<typeof ScheduleResponse>;

// The library has tighter limits than the existing firing endpoint.
export const LIBRARY_LIMITS = {
	schedules: 20,
	steps: 40,
	nameBytes: 64,
} as const;
export const LIBRARY_ERRORS = {
	name: "schedule name must contain 1 to 64 UTF-8 bytes after trimming",
	steps: "schedule must have at most 40 steps",
	revision: "a positive revision is required",
	duplicate: "schedule name already exists",
	stale: "schedule revision has changed",
	missing: "schedule not found",
	full: "schedule library is full",
	busy: "schedule library is read-only while firing",
	storage: "schedule storage unavailable",
} as const;

const validName = (name: string) =>
	name.length > 0 &&
	!name.includes("\0") &&
	name.isWellFormed() &&
	new TextEncoder().encode(name).length <= LIBRARY_LIMITS.nameBytes;
const revision = z
	.number({ error: LIBRARY_ERRORS.revision })
	.int({ error: LIBRARY_ERRORS.revision })
	.min(1, { error: LIBRARY_ERRORS.revision })
	.max(4_294_967_295, { error: LIBRARY_ERRORS.revision });
const librarySteps = ScheduleRequest.shape.schedule.max(LIBRARY_LIMITS.steps, {
	error: LIBRARY_ERRORS.steps,
});
export const LibraryCreateRequest = z.object(
	{
		name: ScheduleRequest.shape.name
			.trim()
			.refine(validName, { error: LIBRARY_ERRORS.name }),
		schedule: librarySteps,
	},
	{ error: ERROR_REASONS.missingKey }
);
export const LibraryDeleteRequest = z.object(
	{ revision },
	{ error: LIBRARY_ERRORS.revision }
);
export const LibraryUpdateRequest = LibraryDeleteRequest.extend(
	LibraryCreateRequest.shape
);
export type LibraryCreateRequest = z.infer<typeof LibraryCreateRequest>;
export type LibraryUpdateRequest = z.infer<typeof LibraryUpdateRequest>;
export type LibraryDeleteRequest = z.infer<typeof LibraryDeleteRequest>;

const summary = z.strictObject({
	id: z.string().min(1),
	revision,
	name: z.string().refine((name) => name === name.trim() && validName(name)),
	step_count: z.int().min(1).max(LIBRARY_LIMITS.steps),
});
export const ScheduleLibrary = z.strictObject({
	schedules: z.array(summary).max(LIBRARY_LIMITS.schedules),
});
export type ScheduleLibrary = z.infer<typeof ScheduleLibrary>;
export const SavedSchedule = summary
	.omit({ step_count: true })
	.extend({ schedule: librarySteps });
export type SavedSchedule = z.infer<typeof SavedSchedule>;

// Exported as JSON Schema by scripts/generate-json-schema.ts.
export const schemas = {
	LibraryCreateRequest,
	LibraryUpdateRequest,
	LibraryDeleteRequest,
	ScheduleLibrary,
	SavedSchedule,
	FiringRecord,
	KilnState,
	ScheduleRequest,
	ScheduleStep,
	ResumeRequest,
	OkResponse,
	ErrorResponse,
} as const;
