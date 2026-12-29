import type {
	Recovery,
	SavedSchedule,
	ScheduleStep,
} from "@esphome-kiln-controller/contract";
import {
	ERROR_REASONS,
	LIBRARY_ERRORS,
} from "@esphome-kiln-controller/contract";
import { stepsHash } from "@esphome-kiln-controller/contract/steps-hash";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import { Profiler, useCallback } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import type { Mock } from "vitest";
import { vi } from "vitest";
import recorded from "../../../packages/contract/fixtures/firing/running.json";
import heating from "../../../packages/contract/fixtures/state/heating-ramp.json";
import idle from "../../../packages/contract/fixtures/state/idle.json";
import { routes } from "./app";

// Test helpers shared by the schedule test files.

const LIBRARY_PATH =
	/^\/kiln\/schedules(?:\/(?<id>[^/]+))?(?<remove>\/delete)?$/u;

export const error = (status: number, reason: string) =>
	Response.json({ status: "error", reason }, { status });

export interface FakeKiln {
	/** Runs as POST /kiln/schedule arrives, before the kiln answers it. */
	beforeStart?: () => void;
	busy: boolean;
	down: boolean;
	/**
	 * Cancels that stop the firing but can't record it (500 endFailed). Until
	 * one succeeds, starts are refused the same way.
	 */
	endFailures: number;
	endPending: boolean;
	entries: Map<string, SavedSchedule>;
	fetch: Mock<typeof fetch>;
	/** The firing started through POST /kiln/schedule. */
	firing: { name: string; schedule: ScheduleStep[] } | null;
	/** An interrupted firing awaiting review. Resuming it runs the heating-ramp fixture. */
	recovery: Recovery | null;
	requests: string[];
	/** A firing the fake started itself, with the heating-ramp fixture. */
	running: boolean;
	temperature: number | null;
}

// GET /kiln/state
function stateResponse(kiln: FakeKiln) {
	const { firing } = kiln;
	const running = kiln.running || firing !== null;
	let phase = "unknown";
	if (kiln.temperature !== null) {
		phase = kiln.temperature > 50 ? "cooling" : "idle";
	}
	return Response.json({
		...(running ? heating : idle),
		...(firing
			? {
					step: 0,
					schedule: {
						name: firing.name,
						steps_hash: stepsHash(firing.schedule),
					},
				}
			: {}),
		opening:
			running || kiln.recovery
				? null
				: {
						phase,
						ready_temperature: 50,
						valid_for_ms: phase === "unknown" ? 0 : 30_000,
					},
		temperature: kiln.temperature,
		recovery: running ? null : kiln.recovery,
	});
}

// POST /kiln/recovery/resume, with the firmware's refusals.
function resumeRequest(kiln: FakeKiln, init?: RequestInit) {
	const { id } = JSON.parse(String(init?.body));
	if (!kiln.recovery) {
		return error(409, ERROR_REASONS.recoveryNone);
	}
	if (kiln.recovery.id !== id) {
		return error(409, ERROR_REASONS.recoveryChanged);
	}
	if (!kiln.recovery.eligible) {
		return error(409, ERROR_REASONS.recoveryUnavailable);
	}
	kiln.recovery = null;
	kiln.running = true;
	return Response.json({ status: "ok" });
}

// POST /kiln/schedule and /kiln/schedule/cancel, with the firmware's refusals.
function firingRequest(kiln: FakeKiln, url: string, init?: RequestInit) {
	if (url === "/kiln/schedule/cancel") {
		const discarding = !(kiln.running || kiln.firing);
		kiln.running = false;
		kiln.firing = null;
		if (kiln.endFailures > 0) {
			kiln.endFailures -= 1;
			kiln.endPending = !discarding;
			return error(500, ERROR_REASONS.endFailed);
		}
		kiln.endPending = false;
		kiln.recovery = null;
		return Response.json({ status: "ok" });
	}
	kiln.beforeStart?.();
	if (kiln.endPending) {
		return error(500, ERROR_REASONS.endFailed);
	}
	if (kiln.temperature === null) {
		return error(409, ERROR_REASONS.sensorNotReady);
	}
	if (kiln.running || kiln.firing) {
		return error(409, ERROR_REASONS.scheduleRunning);
	}
	if (kiln.recovery) {
		return error(409, ERROR_REASONS.recoveryPending);
	}
	kiln.firing = JSON.parse(String(init?.body));
	return Response.json({ status: "ok" });
}

/** A kiln library in memory, with the API's revision and name rules. */
export function fakeKiln(
	initial: Omit<SavedSchedule, "id" | "revision">[] = []
) {
	let next = 0;
	const entries = new Map<string, SavedSchedule>();
	const add = (name: string, schedule: ScheduleStep[]) => {
		next += 1;
		const saved = { id: `${next}-1`, revision: 1, name, schedule };
		entries.set(saved.id, saved);
		return saved;
	};
	for (const { name, schedule } of initial) {
		add(name, schedule);
	}
	const clash = (name: string, id?: string) =>
		[...entries.values()].some(
			(entry) => entry.name === name && entry.id !== id
		);

	function read(id?: string): Response {
		if (!id) {
			return Response.json({
				schedules: [...entries.values()].map(({ schedule, ...summary }) => ({
					...summary,
					step_count: schedule.length,
				})),
			});
		}
		const saved = entries.get(id);
		return saved ? Response.json(saved) : error(404, LIBRARY_ERRORS.missing);
	}

	function write(
		body: { name: string; revision?: number; schedule: ScheduleStep[] },
		id?: string,
		remove = false
	): Response {
		if (!id) {
			return clash(body.name)
				? error(409, LIBRARY_ERRORS.duplicate)
				: Response.json(add(body.name, body.schedule));
		}
		const saved = entries.get(id);
		if (!saved) {
			return error(404, LIBRARY_ERRORS.missing);
		}
		if (saved.revision !== body.revision) {
			return error(409, LIBRARY_ERRORS.stale);
		}
		if (remove) {
			entries.delete(id);
			return Response.json({ status: "ok" });
		}
		if (clash(body.name, id)) {
			return error(409, LIBRARY_ERRORS.duplicate);
		}
		const updated = {
			...saved,
			revision: saved.revision + 1,
			name: body.name,
			schedule: body.schedule,
		};
		entries.set(id, updated);
		return Response.json(updated);
	}

	const kiln: FakeKiln = {
		entries,
		temperature: 20,
		firing: null,
		endFailures: 0,
		endPending: false,
		recovery: null,
		running: false,
		busy: false,
		down: false,
		requests: [],
		fetch: vi.fn<typeof fetch>((input, init) => {
			const method = init?.method ?? "GET";
			const url = String(input);
			kiln.requests.push(`${method} ${url}`);
			if (kiln.down) {
				return Promise.reject(new TypeError("Failed to fetch"));
			}
			if (url === "/kiln/state") {
				return Promise.resolve(stateResponse(kiln));
			}
			if (url === "/kiln/schedule" || url === "/kiln/schedule/cancel") {
				return Promise.resolve(firingRequest(kiln, url, init));
			}
			if (url === "/kiln/recovery/resume") {
				return Promise.resolve(resumeRequest(kiln, init));
			}
			if (url.startsWith("/kiln/firing")) {
				const { firing } = kiln;
				return Promise.resolve(
					Response.json({
						...recorded,
						samples: [],
						schedule: firing
							? { name: firing.name, steps: firing.schedule }
							: recorded.schedule,
					})
				);
			}
			const { id, remove } = LIBRARY_PATH.exec(url)?.groups ?? {};
			if (method === "GET") {
				return Promise.resolve(read(id));
			}
			if (kiln.busy) {
				return Promise.resolve(error(409, LIBRARY_ERRORS.busy));
			}
			return Promise.resolve(
				write(JSON.parse(String(init?.body)), id, Boolean(remove))
			);
		}),
	};
	vi.stubGlobal("fetch", kiln.fetch);
	return kiln;
}

/** Calls `onCommit` with the page's text as each commit inside it lands. */
export function CommitWatcher({
	children,
	onCommit,
}: {
	children: ReactNode;
	onCommit: (text: string) => void;
}) {
	const handleRender = useCallback(
		() => onCommit(document.body.textContent ?? ""),
		[onCommit]
	);
	return (
		<Profiler id="commits" onRender={handleRender}>
			{children}
		</Profiler>
	);
}

export function renderApp(
	path = "/",
	onCommit: (text: string) => void = () => undefined
) {
	const client = new QueryClient({
		defaultOptions: { queries: { gcTime: Number.POSITIVE_INFINITY } },
	});
	const router = createMemoryRouter(routes, { initialEntries: [path] });
	render(
		<QueryClientProvider client={client}>
			<CommitWatcher onCommit={onCommit}>
				<RouterProvider router={router} />
			</CommitWatcher>
		</QueryClientProvider>
	);
	return { client, router };
}
