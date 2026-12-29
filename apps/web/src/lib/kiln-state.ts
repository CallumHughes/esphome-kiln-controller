import type {
	FiringOutcome,
	KilnState,
	LastFiring,
} from "@esphome-kiln-controller/contract";
import type { QueryClient } from "@tanstack/react-query";
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { STEP_LIMITS } from "./schedule-library";

export interface Reading {
	openingExpiresAt: number;
	/** When it arrived. The query's dataUpdatedAt also moves on a cache write. */
	readAt: number;
	/** The temperature is still useful, but the recovery has been resumed. */
	resumed?: boolean;
	state: KilnState;
	/**
	 * The `readAt` of the first reading in this unbroken run: no two in a row
	 * are more than LIVE_READING_LIMIT apart.
	 */
	unbrokenSince: number;
}

export type RecordedFiring = Pick<
	KilnState,
	"id" | "schedule" | "start_temperature" | "started_at"
>;

/** What identifies the last firing. Its details come from its record. */
export type EndedFiring = Pick<LastFiring, "ended_at" | "id" | "outcome">;

// An id can repeat after a failed save, and a clock that never synced
// reports zero. Include every fixed field in the cache and confirmation keys.
export function chartIdentity({
	id,
	schedule,
	start_temperature,
	started_at,
}: RecordedFiring) {
	return JSON.stringify([
		id,
		started_at,
		start_temperature,
		schedule.name,
		schedule.steps_hash,
	]);
}

/**
 * Which ended firing a reading reports. A record is its only if the first three
 * match. Without a synced clock at the end, a firing after a reboot could match
 * on those too, so an untimed one is only the same within one unbroken run of
 * readings.
 */
export function endedIdentity(
	{ ended_at, id, outcome }: EndedFiring,
	unbrokenSince: number
) {
	return ended_at === 0
		? ([id, ended_at, outcome, unbrokenSince] as const)
		: ([id, ended_at, outcome] as const);
}

export function firingIdentity(state: KilnState) {
	if (state.running) {
		return chartIdentity(state);
	}
	const { recovery } = state;
	return recovery
		? JSON.stringify(["interrupted", recovery.id, recovery.checkpoint])
		: "idle";
}

function isNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

function inRange(value: unknown, { min, max }: { min: number; max: number }) {
	return (
		isNumber(value) && Number.isInteger(value) && value >= min && value <= max
	);
}

export function validStep(step: unknown) {
	return (
		Array.isArray(step) &&
		step.length === 3 &&
		inRange(step[0], STEP_LIMITS.ramp) &&
		inRange(step[1], STEP_LIMITS.target) &&
		inRange(step[2], STEP_LIMITS.hold)
	);
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function isSchedule(value: unknown) {
	return (
		isObject(value) &&
		typeof value.name === "string" &&
		Array.isArray(value.steps) &&
		value.steps.every(
			(step) => Array.isArray(step) && step.length === 3 && step.every(isNumber)
		)
	);
}

function isCheckpoint(value: unknown) {
	return (
		isObject(value) &&
		Number.isSafeInteger(value.step) &&
		(value.phase === "ramp" || value.phase === "hold") &&
		isNumber(value.hold_remaining) &&
		isNumber(value.target_temperature) &&
		isNumber(value.temperature) &&
		isNumber(value.saved_at)
	);
}

// The reasons and reset reason are only checked to be strings: the page shows
// one this UI doesn't know as the kiln sent it.
function isRecovery(value: unknown) {
	return (
		isObject(value) &&
		Number.isSafeInteger(value.id) &&
		isSchedule(value.schedule) &&
		isNumber(value.started_at) &&
		isNumber(value.start_temperature) &&
		(value.checkpoint === null || isCheckpoint(value.checkpoint)) &&
		(value.offline_seconds === null || isNumber(value.offline_seconds)) &&
		typeof value.reset_reason === "string" &&
		typeof value.eligible === "boolean" &&
		Array.isArray(value.reasons) &&
		value.reasons.every((reason) => typeof reason === "string")
	);
}

function isSummary(value: unknown) {
	return (
		isObject(value) &&
		typeof value.name === "string" &&
		inRange(value.steps_hash, { min: 0, max: 4_294_967_295 })
	);
}

export function isOutcome(value: unknown): value is FiringOutcome {
	return value === "completed" || value === "cancelled" || value === "fault";
}

function isLastFiring(value: unknown) {
	return (
		isObject(value) &&
		Number.isSafeInteger(value.id) &&
		isNumber(value.ended_at) &&
		isOutcome(value.outcome)
	);
}

function validOpening(state: Record<string, unknown>) {
	const { opening, last_firing, temperature } = state;
	if (state.running || state.recovery) {
		return opening === null && last_firing === null;
	}
	if (last_firing !== null && !isLastFiring(last_firing)) {
		return false;
	}
	if (
		!(isObject(opening) && isNumber(opening.ready_temperature)) ||
		opening.ready_temperature < 0 ||
		opening.ready_temperature > 1400 ||
		!inRange(opening.valid_for_ms, { min: 0, max: 30_000 })
	) {
		return false;
	}
	if (opening.phase === "unknown") {
		return opening.valid_for_ms === 0;
	}
	if (!isNumber(temperature) || opening.valid_for_ms === 0) {
		return false;
	}
	if (temperature > opening.ready_temperature) {
		return opening.phase === "cooling";
	}
	return opening.phase === (last_firing ? "ready" : "idle");
}

// ESPHome answers HTTP 200 with `{}` when the state JSON overflows its buffer.
// Check the fields the UI reads by hand so zod stays out of the bundle.
// A bad start time or start temperature prevents a record match but must
// never hide live readings or Stop.
function isKilnState(value: unknown): value is KilnState {
	if (!isObject(value)) {
		return false;
	}
	return (
		validOpening(value) &&
		Number.isSafeInteger(value.id) &&
		typeof value.running === "boolean" &&
		Number.isSafeInteger(value.step) &&
		(value.temperature === null || isNumber(value.temperature)) &&
		isNumber(value.target_temperature) &&
		isSummary(value.schedule) &&
		(value.recovery === null || isRecovery(value.recovery))
	);
}

/** The start of every key in firing-record.ts. */
export const firingRecordKey = ["kiln", "firing-record"] as const;

/** The start of the key of everything read after any end of this firing id. */
export const endedRecordKey = (id: number) =>
	[...firingRecordKey, "ended", id] as const;

/**
 * If saving Stop failed, the same firing can resume and end again, and after a
 * failed read at boot the kiln can find an older firing with the same id. So
 * once an id runs or awaits review, what was read after its earlier ends no
 * longer applies, even if its next one matches.
 */
function forgetEnds(client: QueryClient, { id, recovery, running }: KilnState) {
	const unended = running ? id : recovery?.id;
	if (unended !== undefined) {
		client.removeQueries({ queryKey: endedRecordKey(unended) });
	}
}

/** Forgets what the state rules out before anything can render with it. */
async function readState(
	client: QueryClient,
	signal: AbortSignal
): Promise<Pick<Reading, "openingExpiresAt" | "state">> {
	// Count the whole round trip against the advisory. A slow response must
	// never extend the life of a sensor publication.
	const requestedAt = Date.now();
	const response = await fetch(`${import.meta.env.VITE_KILN_URL}kiln/state`, {
		cache: "no-store",
		signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
	});
	if (!response.ok) {
		throw new Error(`Kiln returned HTTP ${response.status}`);
	}
	const state: unknown = await response.json();
	if (!isKilnState(state)) {
		throw new Error("Kiln sent an incomplete state");
	}
	// A cancelled read isn't published, so it mustn't clear anything either.
	signal.throwIfAborted();
	// The timeout may not count time the browser spent suspended. A reply from
	// before it isn't live, and the kiln may have restarted since. Either way,
	// in case the browser's clock was set back.
	if (Math.abs(Date.now() - requestedAt) > LIVE_READING_LIMIT) {
		throw new Error("Kiln's state arrived too late");
	}
	forgetEnds(client, state);
	return {
		state,
		openingExpiresAt: requestedAt + (state.opening?.valid_for_ms ?? 0),
	};
}

/** How often the UI reads the kiln's state while a page that uses it is open. */
export const POLL_INTERVAL = 5000;

export const kilnStateKey = ["kiln", "state"] as const;

/**
 * How long a reading counts as live. This UI controls a heater that reaches
 * 1400 °C, so a reading is shown as live only while it's this recent: two
 * poll intervals, so one slow or failed poll doesn't flip the page to
 * last-known. Older readings, and any reading a firing start or stop has
 * invalidated, are stale and labelled as last known until a new one arrives.
 * Status reads this as the query's `isStale`.
 */
export const LIVE_READING_LIMIT = 2 * POLL_INTERVAL;

/** Dates a reading that has just arrived, and joins it to the run before it. */
function dateReading(previous: Reading | undefined) {
	const readAt = Date.now();
	const unbroken =
		previous !== undefined &&
		// Either way, in case the browser's clock was set back.
		Math.abs(readAt - previous.readAt) <= LIVE_READING_LIMIT;
	return { readAt, unbrokenSince: unbroken ? previous.unbrokenSince : readAt };
}

/**
 * Polls `/kiln/state`. Every caller polls, and calls share one request.
 * Pass `refetchOnMount: "always"` to read the kiln on mount even when the
 * cached reading is live. This still joins any in-flight request.
 */
export function useKilnState({
	refetchOnMount = true,
}: {
	refetchOnMount?: true | "always";
} = {}) {
	return useQuery({
		queryKey: kilnStateKey,
		queryFn: async ({ client, signal }): Promise<Reading> => {
			const reading = await readState(client, signal);
			return {
				...reading,
				...dateReading(client.getQueryData<Reading>(kilnStateKey)),
			};
		},
		retry: false,
		refetchInterval: POLL_INTERVAL,
		refetchOnMount,
		staleTime: LIVE_READING_LIMIT,
		networkMode: "always",
	});
}

// Above this an idle kiln is still cooling from its last firing, so its
// reading says nothing about where a later firing will start.
const PREVIEW_AMBIENT_LIMIT = 50;

// Scope the reading to the page, so saving a revision can remount the form
// without changing the starting point. Status keeps its own polling query.
// Only an idle kiln near room temperature gives the preview its starting
// point. A firing, hot or unreachable kiln gives null, and the preview
// assumes room temperature. The same reading tells a schedule's page whether
// an interrupted firing awaits review. The start dialog takes a new reading.
export function usePageReading() {
	const page = useId();
	const { data } = useQuery({
		queryKey: ["page-reading", page],
		queryFn: async ({ client, signal }) =>
			(await readState(client, signal)).state,
		staleTime: "static",
		retry: false,
		networkMode: "always",
	});
	let previewTemperature: number | null = null;
	if (
		data &&
		!data.running &&
		data.temperature !== null &&
		data.temperature <= PREVIEW_AMBIENT_LIMIT
	) {
		previewTemperature = Math.max(0, Math.round(data.temperature));
	}
	return { interrupted: Boolean(data?.recovery), previewTemperature };
}
