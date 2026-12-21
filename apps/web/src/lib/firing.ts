import type {
	ResumeRequest,
	ScheduleRequest,
} from "@esphome-kiln-controller/contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { Reading } from "./kiln-state";
import { kilnStateKey } from "./kiln-state";

// Firing controls: POST /kiln/schedule, /kiln/schedule/cancel and
// /kiln/recovery/resume. Kept apart from schedule-library.ts, which only
// stores schedules.

// Copies of the contract's reasons: importing them would bundle zod.
// firing.test.ts checks they still match.
export const FIRING_REASONS = {
	endFailed: "could not persist firing stop, retry cancel",
	sensorNotReady: "temperature sensor not ready",
	scheduleRunning: "schedule already running",
	recoveryPending: "interrupted firing awaiting review",
	recoveryNone: "no interrupted firing",
	recoveryChanged: "interrupted firing has changed",
	recoveryUnavailable: "recovery not available",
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

async function post(path: string, body?: ScheduleRequest | ResumeRequest) {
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

/**
 * Stops whatever firing the kiln is running and turns the heater off. With
 * no firing running, it discards an interrupted firing awaiting review.
 */
export function cancelFiring() {
	return post("schedule/cancel");
}

/**
 * Resumes the interrupted firing the user reviewed. The kiln refuses if
 * another one has taken its place or it can no longer be resumed.
 */
export function resumeFiring(id: number) {
	return post("recovery/resume", { id });
}

export const firingMutationKey = ["kiln", "firing"] as const;

/** The start of every key in firing-record.ts. */
export const firingRecordKey = ["kiln", "firing-record"] as const;

export type FiringAction = "start" | "stop" | "resume" | "discard";

// networkMode "always": a browser that thinks it's offline must not queue a
// firing to send later. No retries: an unconfirmed request is never resent.
// After a start or resume, waiting for another state read could leave
// Stop out of reach for the entire request timeout.
function useFiringMutation<T>(
	kind: FiringAction,
	request: (input: T) => Promise<void>
) {
	const client = useQueryClient();
	return useMutation({
		mutationKey: firingMutationKey,
		mutationFn: request,
		// The kiln answers one request at a time, so a firing action mustn't
		// queue behind the pages of a chart. Not awaited: nothing delays it.
		onMutate: () => {
			void client.cancelQueries({ queryKey: firingRecordKey });
		},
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
			if (kind === "resume" && !error) {
				// Keep the last temperature across Status remounts. Require a
				// full reading before showing the firing again.
				void client.cancelQueries({ queryKey: kilnStateKey });
				client.setQueryData<Reading>(
					kilnStateKey,
					(previous) => previous && { ...previous, resumed: true }
				);
				void client.invalidateQueries({ queryKey: kilnStateKey });
				return;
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

export function useResumeFiring() {
	return useFiringMutation("resume", resumeFiring);
}

/** Discarding an interrupted firing is a cancel with no firing running. */
export function useDiscardFiring() {
	return useFiringMutation("discard", cancelFiring);
}

const UNCONFIRMED: Record<FiringAction, string> = {
	start:
		"Could not confirm whether the firing started. Check Status before trying again.",
	stop: "Could not confirm the kiln stopped. It may still be heating. Check Status.",
	resume:
		"Could not confirm whether the firing resumed. Check Status before trying again.",
	discard:
		"Could not confirm the interrupted firing was discarded. Check Status before trying again.",
};

// Cancel and discard stop the heater, but the kiln couldn't record it, so a
// restart could offer the firing for recovery. Starts are refused until a
// cancel succeeds.
const END_FAILED: Record<FiringAction, string> = {
	start:
		"The kiln couldn't record that its last firing stopped, so it won't start another. Stop the last firing again first.",
	stop: "The heater is off, but the kiln couldn't record that the firing stopped. Stop it again, or a restart may offer to resume it.",
	resume:
		"The kiln couldn't record that its last firing stopped. Stop it again before resuming.",
	discard:
		"The kiln couldn't record the discard, so the firing is still awaiting review. Discard it again.",
};

/** Whether the kiln stopped but couldn't record it, and needs another cancel. */
export function isEndFailed(error: unknown) {
	return (
		error instanceof FiringError && error.reason === FIRING_REASONS.endFailed
	);
}

/** What to tell the user about a failed firing request. */
export function describeFiringError(error: unknown, kind: FiringAction) {
	if (!(error instanceof FiringError) || error.status === 0) {
		return UNCONFIRMED[kind];
	}
	switch (error.reason) {
		case FIRING_REASONS.endFailed:
			return END_FAILED[kind];
		case FIRING_REASONS.scheduleRunning:
			return "Another firing started before this one. Nothing was replaced.";
		case FIRING_REASONS.sensorNotReady:
			return "The kiln has no temperature reading yet, so it can't start a firing.";
		case FIRING_REASONS.recoveryPending:
			return "An interrupted firing is awaiting review. Resume or discard it on Status before starting another.";
		case FIRING_REASONS.recoveryNone:
			return "There's no interrupted firing to resume. It may have been resumed or discarded elsewhere. Check Status.";
		case FIRING_REASONS.recoveryChanged:
			return "The interrupted firing changed since you reviewed it. Nothing was resumed. Review it again.";
		case FIRING_REASONS.recoveryUnavailable:
			return "The kiln can no longer resume this firing. Nothing was resumed. Check the reasons on Status.";
		default:
			return error.reason
				? `The kiln refused: ${error.reason}.`
				: error.message;
	}
}
