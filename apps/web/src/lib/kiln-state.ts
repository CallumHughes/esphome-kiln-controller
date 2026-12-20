import type { KilnState } from "@esphome-kiln-controller/contract";
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { STEP_LIMITS } from "./schedule-library";

interface Reading {
	etag: string | null;
	state: KilnState;
}

// The API has no separate firing id. These fields stay fixed as it progresses.
export function firingIdentity(state: KilnState) {
	return state.running
		? JSON.stringify([
				state.started_at,
				state.start_temperature,
				state.schedule.name,
				state.schedule.steps,
			])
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

// ESPHome answers HTTP 200 with `{}` when the state JSON overflows its buffer.
// Check the fields the UI reads by hand so zod stays out of the bundle.
// Only the fields for the live readings and step list are required, so a
// firmware that drifts from this UI's copy of the limits still shows the
// temperature. isPlannable() decides whether the firing plan can be drawn.
function isKilnState(value: unknown): value is KilnState {
	if (typeof value !== "object" || value === null) {
		return false;
	}
	const state = value as Record<string, unknown>;
	const schedule = state.schedule as Record<string, unknown> | null;
	return (
		typeof state.running === "boolean" &&
		Number.isSafeInteger(state.step) &&
		(state.temperature === null || isNumber(state.temperature)) &&
		isNumber(state.target_temperature) &&
		typeof schedule === "object" &&
		schedule !== null &&
		typeof schedule.name === "string" &&
		Array.isArray(schedule.steps) &&
		schedule.steps.every(
			(step) => Array.isArray(step) && step.length === 3 && step.every(isNumber)
		)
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
	return { state, etag: response.headers.get("ETag") };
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
// Only an idle kiln near room temperature gives the reading. A firing, hot or
// unreachable kiln gives null, and the preview assumes room temperature.
export function usePreviewTemperature() {
	const page = useId();
	const { data } = useQuery({
		queryKey: ["preview-temperature", page],
		queryFn: async ({ signal }) => {
			const { state } = await readState(signal);
			const { running, temperature } = state;
			if (
				running ||
				temperature === null ||
				temperature > PREVIEW_AMBIENT_LIMIT
			) {
				return null;
			}
			return Math.max(0, Math.round(temperature));
		},
		staleTime: "static",
		retry: false,
		networkMode: "always",
	});
	return data ?? null;
}
