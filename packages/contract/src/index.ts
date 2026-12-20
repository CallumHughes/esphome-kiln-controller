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

// Response of GET /kiln/state, as built by write_state() in json_contract.cpp.
// Strict: an unknown field is a contract change, not something to ignore.
export const KilnState = z
	.strictObject({
		// true while a schedule is loaded
		running: z.boolean(),
		// index into schedule.steps; equals steps.length for the one tick between
		// finishing the last step and the reset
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
		schedule: z.strictObject({
			// "" when idle
			name: z.string(),
			// [] when idle
			steps: z.array(ScheduleStep),
		}),
	})
	.refine((s) => s.running === s.schedule.steps.length > 0, {
		error: "running must be true exactly when schedule.steps is not empty",
	})
	.refine((s) => s.step <= s.schedule.steps.length, {
		error: "step must not be past the end of schedule.steps",
	});
export type KilnState = z.infer<typeof KilnState>;

// 200 from POST /kiln/schedule and POST /kiln/schedule/cancel.
export const OkResponse = z.strictObject({ status: z.literal("ok") });
export type OkResponse = z.infer<typeof OkResponse>;

// Sent with HTTP 409 (sensor not ready, or a schedule already running), 400
// (body not delivered whole) or 422 (not a valid schedule). `reason` is one of ERROR_REASONS today, but clients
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
	KilnState,
	ScheduleRequest,
	ScheduleStep,
	OkResponse,
	ErrorResponse,
} as const;
