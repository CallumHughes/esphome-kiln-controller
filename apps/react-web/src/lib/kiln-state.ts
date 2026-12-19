import type { KilnState } from "@esphome-kiln-controller/contract";
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";

interface Reading {
	etag: string | null;
	state: KilnState;
}

function isNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

// ESPHome answers HTTP 200 with `{}` when the state JSON overflows its buffer.
// Check the fields the UI reads by hand so zod stays out of the bundle.
function isKilnState(value: unknown): value is KilnState {
	if (typeof value !== "object" || value === null) {
		return false;
	}
	const state = value as Record<string, unknown>;
	const schedule = state.schedule as Record<string, unknown> | null;
	return (
		typeof state.running === "boolean" &&
		Number.isInteger(state.step) &&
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

export function useKilnState() {
	return useQuery({
		queryKey: ["kiln", "state"],
		queryFn: ({ client, queryKey, signal }) =>
			readState(signal, client.getQueryData<Reading>(queryKey)),
		retry: false,
		refetchInterval: 5000,
		networkMode: "always",
	});
}

// Scope the reading to the page, so saving a revision can remount the form
// without changing the starting point. Status keeps its own polling query.
export function usePreviewTemperature() {
	const page = useId();
	const { data } = useQuery({
		queryKey: ["preview-temperature", page],
		queryFn: async ({ signal }) => {
			const { state } = await readState(signal);
			return Math.max(0, Math.round(state.temperature ?? 0));
		},
		staleTime: "static",
		retry: false,
		networkMode: "always",
	});
	return data ?? 0;
}
