import type { KilnState } from "@esphome-kiln-controller/contract";
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { STEP_LIMITS } from "./schedule-library";

export interface Reading {
	etag: string | null;
	openingExpiresAt: number;
	/** The temperature is still useful, but the recovery has been resumed. */
	resumed?: boolean;
	state: KilnState;
}

// A running firing's id identifies it. Firmware from before ids (#55) sends
// none, so these fields, which stay fixed as it progresses, stand in. An
// interrupted firing keeps its id when resumed and interrupted again, so its
// checkpoint is part of its identity, and it differs from the running firing
// it becomes.
export function firingIdentity(state: KilnState) {
	if (state.running) {
		return state.id > 0
			? `firing ${state.id}`
			: JSON.stringify([
					state.started_at,
					state.start_temperature,
					state.schedule.name,
					state.schedule.steps,
				]);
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

function validStep(step: unknown) {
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

function isLastFiring(value: unknown) {
	return (
		isObject(value) &&
		Number.isSafeInteger(value.id) &&
		isSchedule(value.schedule) &&
		isNumber(value.started_at) &&
		isNumber(value.ended_at) &&
		isNumber(value.start_temperature) &&
		isNumber(value.peak_temperature) &&
		(value.outcome === "completed" ||
			value.outcome === "cancelled" ||
			value.outcome === "fault")
	);
}

function validOpening(state: Record<string, unknown>) {
	const { opening, last_firing, temperature } = state;
	// Older firmware has neither field.
	if (opening === undefined && last_firing === undefined) {
		return true;
	}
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
		!inRange(opening.valid_for_ms, { min: 0, max: 5000 })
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
// Only the fields for the live readings and step list are required, so a
// firmware that drifts from this UI's copy of the limits still shows the
// temperature. isPlannable() decides whether the firing plan can be drawn.
// Firmware older than firing recovery (#55) sends no `id` or `recovery`,
// which read as 0 and null. A recovery that is sent must be whole: a firing
// awaiting review is never hidden.
function isKilnState(value: unknown): value is KilnState {
	if (!isObject(value)) {
		return false;
	}
	return (
		validOpening(value) &&
		(value.id === undefined || Number.isSafeInteger(value.id)) &&
		typeof value.running === "boolean" &&
		Number.isSafeInteger(value.step) &&
		(value.temperature === null || isNumber(value.temperature)) &&
		isNumber(value.target_temperature) &&
		isSchedule(value.schedule) &&
		(value.recovery === undefined ||
			value.recovery === null ||
			isRecovery(value.recovery))
	);
}

/** Whether the firing's fields are complete and in range, so its plan, duration and finish can be worked out. */
export function isPlannable({
	running,
	schedule,
	start_temperature,
	started_at,
	step,
}: KilnState) {
	return (
		running &&
		schedule.steps.length > 0 &&
		step >= 0 &&
		step <= schedule.steps.length &&
		Number.isSafeInteger(started_at) &&
		started_at >= 0 &&
		Number.isSafeInteger(start_temperature) &&
		schedule.steps.every(validStep)
	);
}

async function readState(
	signal: AbortSignal,
	previous?: Reading
): Promise<Reading> {
	// Count the whole round trip against the advisory. A slow response or a
	// cached 304 must never extend the life of a sensor publication.
	const requestedAt = Date.now();
	const response = await fetch(`${import.meta.env.VITE_KILN_URL}kiln/state`, {
		cache: "no-store",
		headers: previous?.etag ? { "If-None-Match": previous.etag } : {},
		signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
	});
	if (response.status === 304 && previous) {
		return previous;
	}
	if (!response.ok) {
		throw new Error(`Kiln returned HTTP ${response.status}`);
	}
	const state: unknown = await response.json();
	if (!isKilnState(state)) {
		throw new Error("Kiln sent an incomplete state");
	}
	return {
		state: { ...state, id: state.id ?? 0, recovery: state.recovery ?? null },
		etag: response.headers.get("ETag"),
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
		queryFn: ({ client, queryKey, signal }) =>
			readState(signal, client.getQueryData<Reading>(queryKey)),
		retry: false,
		// Leave time for the next poll before a typical 1 Hz reading expires.
		refetchInterval: (query) => {
			const phase = query.state.data?.state.opening?.phase;
			return phase === "ready" || phase === "cooling" ? 3000 : POLL_INTERVAL;
		},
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
		queryFn: async ({ signal }) => (await readState(signal)).state,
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
