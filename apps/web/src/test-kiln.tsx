import type {
	SavedSchedule,
	ScheduleStep,
} from "@esphome-kiln-controller/contract";
import {
	ERROR_REASONS,
	LIBRARY_ERRORS,
} from "@esphome-kiln-controller/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import type { Mock } from "vitest";
import { vi } from "vitest";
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
	entries: Map<string, SavedSchedule>;
	fetch: Mock<typeof fetch>;
	/** The firing started through POST /kiln/schedule. */
	firing: { name: string; schedule: ScheduleStep[] } | null;
	requests: string[];
	/** A firing the fake started itself, with the heating-ramp fixture. */
	running: boolean;
	temperature: number | null;
}

// POST /kiln/schedule and /kiln/schedule/cancel, with the firmware's refusals.
function firingRequest(kiln: FakeKiln, url: string, init?: RequestInit) {
	if (url === "/kiln/schedule/cancel") {
		kiln.running = false;
		kiln.firing = null;
		return Response.json({ status: "ok" });
	}
	kiln.beforeStart?.();
	if (kiln.temperature === null) {
		return error(409, ERROR_REASONS.sensorNotReady);
	}
	if (kiln.running || kiln.firing) {
		return error(409, ERROR_REASONS.scheduleRunning);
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
				const { firing } = kiln;
				return Promise.resolve(
					Response.json({
						...(kiln.running || firing ? heating : idle),
						...(firing
							? {
									step: 0,
									schedule: { name: firing.name, steps: firing.schedule },
								}
							: {}),
						temperature: kiln.temperature,
					})
				);
			}
			if (url === "/kiln/schedule" || url === "/kiln/schedule/cancel") {
				return Promise.resolve(firingRequest(kiln, url, init));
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

export function renderApp(path = "/") {
	const client = new QueryClient({
		defaultOptions: { queries: { gcTime: Number.POSITIVE_INFINITY } },
	});
	const router = createMemoryRouter(routes, { initialEntries: [path] });
	render(
		<QueryClientProvider client={client}>
			<RouterProvider router={router} />
		</QueryClientProvider>
	);
	return { client, router };
}
