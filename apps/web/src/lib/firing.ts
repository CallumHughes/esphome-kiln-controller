import type { ScheduleRequest } from "@esphome-kiln-controller/contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { kilnStateKey } from "./kiln-state";

// Firing controls: POST /kiln/schedule and /kiln/schedule/cancel. Kept apart
// from schedule-library.ts, which only stores schedules.

// Copies of the contract's reasons: importing them would bundle zod.
// firing.test.ts checks they still match.
export const FIRING_REASONS = {
	sensorNotReady: "temperature sensor not ready",
	scheduleRunning: "schedule already running",
} as const;

/**
 * Status 0 means no valid acknowledgement (including a missing or malformed
 * success body), so the kiln may or may not have acted on the request.
 */
export class FiringError extends Error {
	readonly status: number;
	readonly reason: string | undefined;

	constructor(status: number, reason?: string, options?: ErrorOptions) {
		super(
			reason ?? (status ? `Kiln returned HTTP ${status}` : "No response"),
			options
		);
		this.name = "FiringError";
		this.status = status;
		this.reason = reason;
	}
}

async function post(path: string, body?: ScheduleRequest) {
	let response: Response;
	try {
		response = await fetch(`${import.meta.env.VITE_KILN_URL}kiln/${path}`, {
			method: "POST",
			cache: "no-store",
			headers: { "Content-Type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body),
			signal: AbortSignal.timeout(10_000),
		});
	} catch (error) {
		throw new FiringError(0, undefined, { cause: error });
	}
	const result: unknown = await response.json().catch(() => null);
	const reply = typeof result === "object" && result !== null ? result : {};
	if (!response.ok) {
		const reason = "reason" in reply ? reply.reason : undefined;
		throw new FiringError(
			response.status,
			typeof reason === "string" ? reason : undefined
		);
	}
	// Match the contract's strict OkResponse without bundling zod.
	if (
		!("status" in reply) ||
		reply.status !== "ok" ||
		Object.keys(reply).length !== 1
	) {
		throw new FiringError(0);
	}
}

/** Starts a firing. The kiln refuses it while another one runs. */
export function startFiring(request: ScheduleRequest) {
	return post("schedule", request);
}

/** Stops whatever firing the kiln is running and turns the heater off. */
export function cancelFiring() {
	return post("schedule/cancel");
}

export const firingMutationKey = ["kiln", "firing"] as const;

// networkMode "always": a browser that thinks it's offline must not queue a
// firing to send later. No retries: an unconfirmed request is never resent.
// Go straight to Status on an acknowledged start. Waiting for another state
// read here could leave Stop out of reach for the entire request timeout.
function useFiringMutation<T>(
	kind: "start" | "stop",
	request: (input: T) => Promise<void>
) {
	const client = useQueryClient();
	return useMutation({
		mutationKey: firingMutationKey,
		mutationFn: request,
		onSettled: async (_, error) => {
			if (kind === "start" && !error) {
				// Status refetches on mount. Don't let it join a pre-start poll,
				// and mark the pre-start reading stale so Status never shows it
				// as live, however recent it is.
				await client.cancelQueries({ queryKey: kilnStateKey });
				return client.invalidateQueries({
					queryKey: kilnStateKey,
					refetchType: "none",
				});
			}
			return client.invalidateQueries({ queryKey: kilnStateKey });
		},
		networkMode: "always",
		retry: false,
	});
}

export function useStartFiring() {
	return useFiringMutation("start", startFiring);
}

export function useCancelFiring() {
	return useFiringMutation("stop", cancelFiring);
}

/** What to tell the user about a failed start or stop. */
export function describeFiringError(error: unknown, kind: "start" | "stop") {
	if (!(error instanceof FiringError) || error.status === 0) {
		return kind === "start"
			? "Could not confirm whether the firing started. Check Status before trying again."
			: "Could not confirm the kiln stopped. It may still be heating. Check Status.";
	}
	switch (error.reason) {
		case FIRING_REASONS.scheduleRunning:
			return "Another firing started before this one. Nothing was replaced.";
		case FIRING_REASONS.sensorNotReady:
			return "The kiln has no temperature reading yet, so it can't start a firing.";
		default:
			return error.reason
				? `The kiln refused: ${error.reason}.`
				: error.message;
	}
}
