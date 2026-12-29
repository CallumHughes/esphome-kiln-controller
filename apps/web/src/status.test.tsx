import { stepsHash } from "@esphome-kiln-controller/contract/steps-hash";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
	within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, expect, test, vi } from "vitest";
import recordedCooling from "../../../packages/contract/fixtures/firing/cooling.json";
import recordedNoTrace from "../../../packages/contract/fixtures/firing/no-trace.json";
import recordedRunning from "../../../packages/contract/fixtures/firing/running.json";
import recordedGap from "../../../packages/contract/fixtures/firing/running-gap.json";
import firingNone from "../../../packages/contract/fixtures/response/firing-none.json";
import cooling from "../../../packages/contract/fixtures/state/cooling.json";
import finished from "../../../packages/contract/fixtures/state/finished.json";
import heating from "../../../packages/contract/fixtures/state/heating-ramp.json";
import unsynced from "../../../packages/contract/fixtures/state/heating-ramp-ntp-not-synced.json";
import holding from "../../../packages/contract/fixtures/state/holding.json";
import idle from "../../../packages/contract/fixtures/state/idle.json";
import unavailable from "../../../packages/contract/fixtures/state/idle-sensor-not-ready.json";
import coolingState from "../../../packages/contract/fixtures/state/last-cooling.json";
import readyState from "../../../packages/contract/fixtures/state/last-ready.json";
import faultState from "../../../packages/contract/fixtures/state/last-unknown.json";
import interrupted from "../../../packages/contract/fixtures/state/recovery-eligible-hold.json";
import { LIVE_READING_LIMIT } from "./lib/kiln-state";
import { localTimeFormatter } from "./lib/local-time";
import { Status } from "./status";
import { CommitWatcher, renderApp } from "./test-kiln";

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

/** The state with only what Status reads of the last firing. */
function endOnly<T extends Pick<typeof coolingState, "last_firing">>(state: T) {
	const { ended_at, id, outcome } = state.last_firing;
	return { ...state, last_firing: { ended_at, id, outcome } };
}

const lastCooling = endOnly(coolingState);
const ready = endOnly(readyState);
const fault = endOnly(faultState);

const noRecord = () => Response.json(firingNone, { status: 404 });

function summary({ name, steps }: typeof recordedRunning.schedule) {
	return { name, steps_hash: stepsHash(steps) };
}

/** The cooling fixture's record, of the last firing in this state. */
function endedRecord({
	last_firing: { ended_at, outcome },
}: Pick<typeof lastCooling, "last_firing">) {
	return { ...recordedCooling, ended_at, outcome };
}

function planOnly({
	id,
	started_at,
}: Pick<typeof heating, "id" | "started_at">) {
	return async () =>
		Response.json({ ...recordedRunning, id, started_at, samples: [] });
}

function renderStatus(
	fetchMock: typeof fetch,
	client = new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } }),
	record: (url: string) => Promise<Response> = planOnly(heating),
	onCommit: (text: string) => void = () => undefined
) {
	vi.stubGlobal("fetch", ((input, init) => {
		const url = String(input);
		return url.startsWith("/kiln/firing")
			? record(url)
			: fetchMock(input, init);
	}) satisfies typeof fetch);
	render(
		<QueryClientProvider client={client}>
			<MemoryRouter>
				<CommitWatcher onCommit={onCommit}>
					<Status />
				</CommitWatcher>
			</MemoryRouter>
		</QueryClientProvider>
	);
	return client;
}

test.each([
	[idle, "No schedule running"],
	[unavailable, "Sensor not ready"],
	[finished, "Finished"],
] as const)("displays the state for %j", async (state, label) => {
	renderStatus(async () => Response.json(state), undefined, planOnly(state));
	expect(await screen.findByText(label)).toBeDefined();
});

test("keeps the last reading across unchanged and failed requests, then recovers", async () => {
	const read = vi
		.fn<typeof fetch>()
		.mockResolvedValueOnce(Response.json(heating))
		.mockResolvedValueOnce(Response.json(heating))
		.mockResolvedValueOnce(new Response(null, { status: 500 }))
		.mockResolvedValueOnce(Response.json({}))
		.mockResolvedValueOnce(Response.json(idle));
	const client = renderStatus(read);
	expect(screen.getByText("Connecting…")).toBeDefined();
	expect(await screen.findByText("Step 1 of 3")).toBeDefined();
	expect(screen.getByText("312.5")).toBeDefined();
	expect(screen.getByText("318.8")).toBeDefined();
	await act(() => client.refetchQueries());
	expect(read).toHaveBeenCalledTimes(2);
	expect(screen.getByText("Connected")).toBeDefined();
	await act(() => client.refetchQueries());
	expect((await screen.findByRole("alert")).textContent).toContain(
		"last known"
	);
	expect(screen.getByText("312.5")).toBeDefined();
	// ESPHome sends 200 `{}` when the state JSON overflows.
	await act(() => client.refetchQueries());
	// Let the query's batched notification render before checking the page.
	await act(() => new Promise((resolve) => setTimeout(resolve)));
	expect(screen.getByRole("alert").textContent).toContain("last known");
	expect(screen.getByText("Step 1 of 3")).toBeDefined();
	await act(() => client.refetchQueries());
	expect(await screen.findByText("Connected")).toBeDefined();
	expect(screen.getByText("No schedule running")).toBeDefined();
});

const LAST_KNOWN = "Showing the last known readings until the kiln responds.";

test("an idle reading expires while the next poll is still pending", async () => {
	vi.useFakeTimers();
	const poll = Promise.withResolvers<Response>();
	renderStatus(
		vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(Response.json(idle))
			.mockReturnValue(poll.promise)
	);
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(screen.getByText("Connected")).toBeDefined();
	await act(() => vi.advanceTimersByTimeAsync(LIVE_READING_LIMIT));
	expect(screen.getByText("Reconnecting…")).toBeDefined();
	expect(screen.getByText(LAST_KNOWN)).toBeDefined();
	expect(screen.getByText("Firing status unknown")).toBeDefined();
	expect(screen.getByRole("button", { name: "Stop firing" })).toBeDefined();

	poll.resolve(Response.json(idle));
	await act(() => vi.advanceTimersByTimeAsync(10));
	expect(screen.getByText("Connected")).toBeDefined();
	expect(screen.getByText("No schedule running")).toBeDefined();
});

/** Renders Status once with a reading, then leaves the page. */
async function visitWith(response: () => Promise<Response>) {
	const client = renderStatus(response, new QueryClient());
	await act(() => vi.advanceTimersByTimeAsync(100));
	cleanup();
	return client;
}

/** Returns to Status with the kiln's next answer held back. */
function returnTo(client: QueryClient) {
	const { promise, resolve } = Promise.withResolvers<Response>();
	const read = vi.fn<typeof fetch>(() => promise);
	renderStatus(read, client);
	return { read, resolve };
}

test("shows a live cached reading at once on a return visit", async () => {
	vi.useFakeTimers();
	const client = await visitWith(async () => Response.json(heating));
	await vi.advanceTimersByTimeAsync(LIVE_READING_LIMIT - 1000);
	const { read } = returnTo(client);
	expect(screen.getByText("Connected")).toBeDefined();
	expect(screen.getByText("312.5")).toBeDefined();
	expect(screen.getByText("Step 1 of 3")).toBeDefined();
	expect(screen.queryByText(LAST_KNOWN)).toBeNull();
	// A live reading needs no extra request: the next poll is on schedule.
	expect(read).not.toHaveBeenCalled();
	client.clear();
});

test.each([
	["is older than the live limit", 0],
	["was invalidated by a start or stop", 1],
] as const)(
	"marks a cached reading that %s as last known until the kiln responds",
	async (_, invalidated) => {
		vi.useFakeTimers();
		const client = await visitWith(async () => Response.json(idle));
		if (invalidated) {
			await client.invalidateQueries({ refetchType: "none" });
		} else {
			await vi.advanceTimersByTimeAsync(LIVE_READING_LIMIT + 1);
		}
		const { read, resolve } = returnTo(client);
		expect(read).toHaveBeenCalledTimes(1);
		expect(screen.getByText("Reconnecting…")).toBeDefined();
		expect(screen.getByText(LAST_KNOWN)).toBeDefined();
		// An idle reading that isn't live can predate a start: keep Stop.
		expect(screen.getByText("Firing status unknown")).toBeDefined();
		expect(screen.getByRole("button", { name: "Stop firing" })).toBeDefined();
		await act(async () => resolve(Response.json(heating)));
		await act(() => vi.advanceTimersByTimeAsync(100));
		expect(screen.getByText("Connected")).toBeDefined();
		expect(screen.queryByText(LAST_KNOWN)).toBeNull();
		expect(screen.getByText("Step 1 of 3")).toBeDefined();
		client.clear();
	}
);

test.each([
	["without a reading", "Connecting…", false],
	["after a recent reading", "Reconnecting…", true],
] as const)(
	"doesn't report a cached error %s as disconnected until confirmed",
	async (_, badge, earlier) => {
		vi.useFakeTimers();
		const read = vi.fn<typeof fetch>().mockRejectedValue(new Error("offline"));
		if (earlier) {
			read.mockResolvedValueOnce(Response.json(heating));
		}
		const client = renderStatus(read, new QueryClient());
		await act(() => vi.advanceTimersByTimeAsync(100));
		if (earlier) {
			await act(() => client.refetchQueries());
			await act(() => vi.advanceTimersByTimeAsync(0));
		}
		expect(screen.getByText("Disconnected")).toBeDefined();
		cleanup();
		const { resolve } = returnTo(client);
		expect(screen.getByText(badge)).toBeDefined();
		expect(screen.queryByText("Disconnected")).toBeNull();
		expect(screen.queryByText("Could not reach the kiln.")).toBeNull();
		expect(screen.queryByText(LAST_KNOWN) !== null).toBe(earlier);
		await act(async () => resolve(Response.error()));
		await act(() => vi.advanceTimersByTimeAsync(0));
		expect(screen.getByText("Disconnected")).toBeDefined();
		client.clear();
	}
);

test("reports a failed initial request and stops polling after unmount", async () => {
	const read = vi
		.fn<typeof fetch>()
		.mockRejectedValue(new TypeError("offline"));
	vi.useFakeTimers();
	renderStatus(read);
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(screen.getByText("Disconnected")).toBeDefined();
	cleanup();
	await vi.advanceTimersByTimeAsync(11_000);
	expect(read).toHaveBeenCalledTimes(1);
});

test("keeps the planned curve and step progress without a synced clock", async () => {
	renderStatus(
		async () => Response.json(unsynced),
		undefined,
		planOnly(unsynced)
	);
	expect(await screen.findByText("Step 1 of 3")).toBeDefined();
	expect(screen.getByText("Elapsed time")).toBeDefined();
	expect(screen.getByText("Estimated duration · 12h 39m")).toBeDefined();
	expect(
		screen.getByText("The kiln clock was not synced", { exact: false })
	).toBeDefined();
	expect(screen.getByRole("slider").getAttribute("aria-valuetext")).toBe(
		"Start · 0s · 21 °C"
	);
	expect(screen.queryByRole("time")).toBeNull();
	expect(screen.queryByText("Elapsed ·", { exact: false })).toBeNull();
});

test("retains the active hold when the sensor is unavailable", async () => {
	renderStatus(async () => Response.json({ ...holding, temperature: null }));
	expect(await screen.findByText("Step 2 of 3")).toBeDefined();
	expect(screen.queryByText("steps completed", { exact: false })).toBeNull();
	expect(screen.getByText("Sensor not ready")).toBeDefined();
	expect(
		screen.getByRole("listitem", { current: "step" }).textContent
	).toContain("Step 2");
});

test("advances through the estimate on an unchanged reading and clears overtime on completion", async () => {
	const eta = (cooling.started_at + 45_555) * 1000;
	vi.useFakeTimers({ now: eta - 5000 });
	// In the final hold, so no ramp is left to push the finish back.
	const finalHold = { ...cooling, target_temperature: 700 };
	const read = vi
		.fn<typeof fetch>()
		.mockResolvedValueOnce(Response.json(finalHold))
		.mockResolvedValueOnce(Response.json(finalHold))
		.mockResolvedValueOnce(Response.json(finished))
		.mockResolvedValueOnce(Response.json(idle));
	renderStatus(read);
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(screen.getByRole("time").getAttribute("datetime")).toBe(
		new Date(eta).toISOString()
	);
	await act(() => vi.advanceTimersByTimeAsync(5000));
	expect(
		screen.getByText("Firing is taking longer than estimated.")
	).toBeDefined();
	expect(screen.getByText("Step 3 of 3")).toBeDefined();
	expect(screen.queryByRole("time")).toBeNull();
	await act(() => vi.advanceTimersByTimeAsync(5000));
	expect(screen.getByText("Finished")).toBeDefined();
	expect(screen.queryByText("Step 3 of 3")).toBeNull();
	expect(screen.queryByRole("listitem", { current: "step" })).toBeNull();
	expect(screen.queryByText("Elapsed ·", { exact: false })).toBeNull();
	expect(
		screen.queryByText("Firing is taking longer than estimated.")
	).toBeNull();
	await act(() => vi.advanceTimersByTimeAsync(5000));
	expect(screen.getByText("No schedule running")).toBeDefined();
	expect(screen.queryByRole("slider")).toBeNull();
});

test("freezes elapsed time while disconnected and catches up on recovery", async () => {
	vi.useFakeTimers({ now: heating.started_at * 1000 + 10_000 });
	renderStatus(
		vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(Response.json(heating))
			.mockRejectedValueOnce(new Error("offline"))
			.mockResolvedValueOnce(Response.json({ ...heating, temperature: 314 }))
	);
	await act(() => vi.advanceTimersByTimeAsync(100));
	const chart = screen.getByRole("slider");
	fireEvent.keyDown(chart, { key: "ArrowRight" });
	expect(chart.getAttribute("aria-valuetext")).toMatch(MEASURED_STOP);
	fireEvent.keyDown(chart, { key: "ArrowRight" });
	const reading = chart.getAttribute("aria-valuetext");
	expect(reading).toContain("Step 1 · Ramp end");
	expect(screen.getByText("312.5")).toBeDefined();
	await act(() => vi.advanceTimersByTimeAsync(5000));
	expect(chart.getAttribute("aria-valuetext")).toBe(reading);
	expect(screen.getByText("Disconnected")).toBeDefined();
	expect(screen.getByText("Elapsed · 10s")).toBeDefined();
	await act(() => vi.advanceTimersByTimeAsync(5000));
	expect(screen.getByText("Connected")).toBeDefined();
	expect(screen.getByText("Elapsed · 20s")).toBeDefined();
	expect(chart.getAttribute("aria-valuetext")).toBe(reading);
	expect(screen.getByText("314.0")).toBeDefined();
});

test("omits the chart when the target is already reached with no hold", async () => {
	const schedule = { name: "Same", steps: [[80, 21, 0]] };
	renderStatus(
		async () => Response.json({ ...heating, schedule: summary(schedule) }),
		undefined,
		async () => Response.json({ ...recordedRunning, schedule, samples: [] })
	);
	expect(await screen.findByText("Estimated duration · 0s")).toBeDefined();
	expect(screen.queryByRole("slider")).toBeNull();
	expect(screen.queryByRole("time")).toBeNull();
});

test("moves the finish past the plan when the kiln falls behind", async () => {
	// 9 h in, the plan has the kiln on step 2, but it is still ramping step 1.
	const now = (heating.started_at + 9 * 3600) * 1000;
	vi.useFakeTimers({ now });
	renderStatus(async () => Response.json(heating));
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(screen.getByText("Step 1 of 3")).toBeDefined();
	expect(screen.getByText("Behind the plan", { exact: false })).toBeDefined();
	expect(screen.getByRole("time").getAttribute("datetime")).toBe(
		new Date(now + (12_656.25 + 19_500) * 1000).toISOString()
	);
});

test("waits for a new reading before timing the firing after a remount", async () => {
	vi.useFakeTimers({ now: heating.started_at * 1000 + 10_000 });
	const client = renderStatus(
		async () => Response.json(heating),
		new QueryClient()
	);
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(screen.getByText("Elapsed · 10s")).toBeDefined();
	cleanup();
	await vi.advanceTimersByTimeAsync(240_000);
	const { promise, resolve } = Promise.withResolvers<Response>();
	renderStatus(() => promise, client);
	expect(screen.getByText("Reconnecting…")).toBeDefined();
	expect(screen.getByRole("slider")).toBeDefined();
	expect(screen.queryByText("Elapsed ·", { exact: false })).toBeNull();
	expect(screen.queryByRole("time")).toBeNull();
	await act(async () => resolve(Response.json(heating)));
	await act(() => vi.advanceTimersByTimeAsync(0));
	expect(screen.getByText("Elapsed · 4m")).toBeDefined();
	expect(screen.getByRole("time")).toBeDefined();
	client.clear();
});

test.each([{ step: 4 }, { started_at: -1 }, { start_temperature: null }])(
	"keeps live readings when firing data is out of range %j",
	async (odd) => {
		renderStatus(async () => Response.json({ ...heating, ...odd }));
		expect(await screen.findByText("Connected")).toBeDefined();
		expect(screen.getByText("312.5")).toBeDefined();
		expect(
			await screen.findByText(
				"step" in odd ? "can't draw the plan" : "Schedule steps unavailable.",
				{ exact: false }
			)
		).toBeDefined();
		expect(screen.queryByRole("slider")).toBeNull();
	}
);

test("rejects a state without live readings", async () => {
	renderStatus(async () => Response.json({ ...heating, temperature: "hot" }));
	expect(await screen.findByText("Disconnected")).toBeDefined();
});

const MEASURED_STOP = /^Measured · .* · 312\.5 °C$/u;
const READING_300 = /^Measured · .* · 300 °C$/u;
const READING_305 = /^Measured · .* · 305\.3 °C$/u;

/** Steps the chart's inspector to the latest reading, or null without one. */
function measuredReading() {
	const chart = screen.getByRole("slider");
	fireEvent.keyDown(chart, { key: "Home" });
	for (let stop = 0; stop <= Number(chart.getAttribute("aria-valuemax")); ) {
		const text = chart.getAttribute("aria-valuetext") ?? "";
		if (text.startsWith("Measured") || text.startsWith("Cooling")) {
			return text;
		}
		stop += 1;
		fireEvent.keyDown(chart, { key: "ArrowRight" });
	}
	return null;
}

test("keeps the live trace across polls only while viewing the same firing", async () => {
	vi.useFakeTimers({ now: heating.started_at * 1000 + 60_000 });
	let temperature: number | null = 300;
	let startedAt = heating.started_at;
	let { id } = heating;
	const read = async () =>
		Response.json({ ...heating, id, started_at: startedAt, temperature });
	const client = renderStatus(read, new QueryClient());
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(measuredReading()).toContain("300 °C");
	temperature = null;
	await act(() => vi.advanceTimersByTimeAsync(5000));
	expect(measuredReading()).toBeNull();
	expect(screen.getByText("Planned")).toBeDefined();

	// A return visit can reuse the query cache, but starts with no trace.
	cleanup();
	renderStatus(read, client, () => planOnly({ id, started_at: startedAt })());
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(screen.queryByText("Planned")).toBeNull();
	temperature = 310;
	await act(() => vi.advanceTimersByTimeAsync(5000));
	expect(measuredReading()).toContain("310 °C");
	// The next firing.
	id += 1;
	startedAt += 60;
	temperature = null;
	await act(() => vi.advanceTimersByTimeAsync(5000));
	expect(screen.queryByText("Planned")).toBeNull();
	expect(screen.getByRole("slider")).toBeDefined();
	client.clear();
});

test.each([
	["the kiln clock is not synced", unsynced],
	["the sensor is not ready", { ...heating, temperature: null }],
] as const)("omits the measured trace when %s", async (_, state) => {
	vi.useFakeTimers({ now: heating.started_at * 1000 + 60_000 });
	renderStatus(async () => Response.json(state), undefined, planOnly(state));
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(screen.getByRole("slider")).toBeDefined();
	expect(measuredReading()).toBeNull();
	expect(screen.queryByText("Planned")).toBeNull();
});

test("follows an overdue firing past the plan and keeps touch inspection", async () => {
	const overdue = heating.started_at * 1000 + 50_000_000;
	vi.useFakeTimers({ now: overdue });
	renderStatus(async () =>
		Response.json({ ...cooling, target_temperature: 700, temperature: 760 })
	);
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(
		screen.getByText("Firing is taking longer than estimated.")
	).toBeDefined();
	expect(measuredReading()).toContain("760 °C");
	expect(screen.getByRole("slider").getAttribute("aria-valuenow")).toBe("6");
	const chart = screen.getByRole("slider");
	// 300 px of plot after the 38 px axis and 12 px margin.
	chart.getBoundingClientRect = () => DOMRect.fromRect({ width: 350 });
	// 65% across is 32,500 s on the extended axis, nearer step 2's ramp end
	// (35,655 s) than step 1's (26,055 s).
	fireEvent.pointerDown(chart, { clientX: 38 + 195 });
	expect(chart.getAttribute("aria-valuetext")).toContain("Step 2 · Ramp end");
});

test("snaps to the latest reading and follows it across polls", async () => {
	vi.useFakeTimers({ now: heating.started_at * 1000 + 60_000 });
	let temperature = 300;
	renderStatus(async () => Response.json({ ...heating, temperature }));
	await act(() => vi.advanceTimersByTimeAsync(100));
	const chart = screen.getByRole("slider");
	// Start, the reading at 60 s, then the plan's five later endpoints.
	expect(chart.getAttribute("aria-valuemax")).toBe("6");
	chart.getBoundingClientRect = () => DOMRect.fromRect({ width: 350 });
	// 60 s is at the very start of a 12.6-hour axis.
	fireEvent.pointerDown(chart, { clientX: 39 });
	expect(chart.getAttribute("aria-valuetext")).toMatch(READING_300);
	temperature = 305.25;
	await act(() => vi.advanceTimersByTimeAsync(5000));
	expect(chart.getAttribute("aria-valuetext")).toMatch(READING_305);
	expect(chart.getAttribute("aria-valuenow")).toBe("1");
});

test("withdraws readiness on sensor faults and lost contact", async () => {
	const client = renderStatus(
		vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(Response.json(ready))
			.mockResolvedValueOnce(Response.json(fault))
			.mockResolvedValueOnce(Response.json(ready))
			.mockResolvedValueOnce(new Response(null, { status: 500 })),
		undefined,
		async () => Response.json(endedRecord(ready))
	);
	expect(await screen.findByText("Ready to open")).toBeDefined();
	expect(await screen.findByText("100.4 °C")).toBeDefined();
	expect(screen.getByText("Cancelled")).toBeDefined();
	expect(screen.queryByText("No schedule running")).toBeNull();
	await act(() => client.refetchQueries());
	expect(await screen.findByText("Opening status unavailable")).toBeDefined();
	expect(screen.getByText("Fault shutdown")).toBeDefined();
	expect(screen.queryByText("Ready to open")).toBeNull();
	await act(() => client.refetchQueries());
	expect(await screen.findByText("Ready to open")).toBeDefined();
	await act(() => client.refetchQueries());
	expect(await screen.findByText("Disconnected")).toBeDefined();
	expect(screen.queryByText("Ready to open")).toBeNull();
	expect(screen.getByRole("button", { name: "Stop firing" })).toBeDefined();
});

test("a hot kiln warns even without a summary until the reading expires", async () => {
	vi.useFakeTimers();
	renderStatus(async () =>
		Response.json({
			...idle,
			temperature: 100,
			opening: { phase: "cooling", ready_temperature: 40, valid_for_ms: 500 },
		})
	);
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(screen.getByText("Cooling")).toBeDefined();
	expect(screen.getByRole("img", { name: "Warning" })).toBeDefined();
	expect(screen.queryByText("Last firing")).toBeNull();
	expect(screen.getByText("Advisory opening threshold · 40 °C")).toBeDefined();
	await act(() => vi.advanceTimersByTimeAsync(400));
	expect(screen.getByText("Opening status unavailable")).toBeDefined();
	expect(screen.queryByRole("img", { name: "Warning" })).toBeNull();
});

test("expires guidance from the request start while keeping the summary and connection", async () => {
	vi.useFakeTimers();
	const client = renderStatus(
		vi
			.fn<typeof fetch>()
			.mockImplementationOnce(async () => {
				await new Promise((resolve) => setTimeout(resolve, 300));
				return Response.json({
					...ready,
					opening: { ...ready.opening, valid_for_ms: 500 },
				});
			})
			.mockResolvedValueOnce(
				Response.json({
					...ready,
					opening: { ...ready.opening, valid_for_ms: 50 },
				})
			)
			.mockResolvedValueOnce(Response.json(ready))
	);
	await act(() => vi.advanceTimersByTimeAsync(400));
	expect(screen.getByText("Ready to open")).toBeDefined();
	await act(() => client.refetchQueries());
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(screen.queryByText("Ready to open")).toBeNull();
	expect(screen.getByText("Opening status unavailable")).toBeDefined();
	expect(screen.getByText("Connected")).toBeDefined();
	expect(screen.getByText("Cancelled")).toBeDefined();
	await act(() => client.refetchQueries());
	await act(() => vi.advanceTimersByTimeAsync(10));
	expect(screen.getByText("Ready to open")).toBeDefined();
});

test("a cached ready reading cannot revive expired opening guidance on return", async () => {
	vi.useFakeTimers();
	const client = new QueryClient();
	// A reading near the end of its window, so it expires while the cached
	// query is still live.
	const read = async () =>
		Response.json({
			...ready,
			opening: { ...ready.opening, valid_for_ms: 4000 },
		});
	renderStatus(read, client);
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(screen.getByText("Ready to open")).toBeDefined();
	cleanup();
	await vi.advanceTimersByTimeAsync(5000);
	renderStatus(read, client);
	expect(screen.getByText("Connected")).toBeDefined();
	expect(screen.getByText("Opening status unavailable")).toBeDefined();
	expect(screen.queryByText("Ready to open")).toBeNull();
});

test("opening guidance stays steady through normal polling", async () => {
	vi.useFakeTimers();
	// The sensor publishes every second, so each poll sees a reading under a
	// second old. The advisory must not lapse between polls.
	const read = vi.fn(async () =>
		Response.json({
			...ready,
			opening: { ...ready.opening, valid_for_ms: 29_000 },
		})
	);
	renderStatus(read);
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(screen.getByText("Ready to open")).toBeDefined();
	// Just before each of the next polls, then past the first reading's window.
	await act(() => vi.advanceTimersByTimeAsync(4800));
	expect(screen.getByText("Ready to open")).toBeDefined();
	await act(() => vi.advanceTimersByTimeAsync(5000));
	expect(screen.getByText("Ready to open")).toBeDefined();
	await act(() => vi.advanceTimersByTimeAsync(20_000));
	expect(screen.getByText("Ready to open")).toBeDefined();
	expect(screen.queryByText("Opening status unavailable")).toBeNull();
	expect(read).toHaveBeenCalledTimes(6);
});

const CLEARS = "Leaving or reloading this page clears the measured line.";
const COOLING_98 = /^Cooling · .* · 98 °C$/u;
const LAST_SAMPLE = /^Cooling · .* · 83\.2 °C$/u;

/** The measured lines' path data as drawn: the recorded line, then the live. */
function measuredPaths(line: "cooling" | "measured" = "measured") {
	return [
		...screen
			.getByRole("slider")
			.querySelectorAll(`path[stroke="var(--color-${line})"]`),
	].map((path) => path.getAttribute("d") ?? "");
}

/** jsdom has no layout, and Recharts draws nothing in a box without a size. */
function layOutChart() {
	vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(640);
	vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(200);
}

/** How many points each unbroken stretch of a drawn line has. */
function stretches(path = "") {
	return path
		.split("M")
		.slice(1)
		.map((stretch) => stretch.split("L").length);
}

test("draws the running firing's record and reads it once", async () => {
	vi.useFakeTimers({ now: (heating.started_at + 310) * 1000 });
	const record = vi.fn(async () => Response.json(recordedRunning));
	renderStatus(async () => Response.json(heating), undefined, record);
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(screen.getByText("Measured")).toBeDefined();
	expect(screen.queryByText(CLEARS)).toBeNull();
	const chart = screen.getByRole("slider");
	chart.focus();
	fireEvent.keyDown(chart, { key: "End" });
	const selected = chart.getAttribute("aria-valuetext");
	await act(() => vi.advanceTimersByTimeAsync(60_000));
	expect(document.activeElement).toBe(chart);
	expect(chart.getAttribute("aria-valuetext")).toBe(selected);
	expect(record).toHaveBeenCalledTimes(1);
});

test.each([
	["has no record", async () => noRecord()],
	["never answers", () => new Promise<Response>(() => undefined)],
	["sends nonsense", async () => Response.json({})],
	["can't be reached", () => Promise.reject(new TypeError("offline"))],
	[
		"sends another firing",
		async () => Response.json({ ...recordedRunning, id: heating.id + 1 }),
	],
])("keeps live readings and Stop when the kiln %s", async (failure, record) => {
	vi.useFakeTimers({ now: (heating.started_at + 310) * 1000 });
	renderStatus(async () => Response.json(heating), undefined, record);
	await act(() => vi.advanceTimersByTimeAsync(30_000));
	expect(screen.getByText("Connected")).toBeDefined();
	expect(screen.getByText("312.5")).toBeDefined();
	expect(screen.queryByRole("alert")).toBeNull();
	expect(
		screen.getByRole("button", { name: "Stop firing" }).matches(":disabled")
	).toBe(false);
	expect(screen.queryByRole("slider")).toBeNull();
	expect(
		screen.getByText(
			failure === "never answers"
				? "Loading schedule steps…"
				: "Schedule steps unavailable."
		)
	).toBeDefined();
});

// Another firing, whose details must never show under the last one.
const OTHER = {
	...recordedCooling,
	schedule: { name: "Glaze", steps: [[111, 1222, 33]] },
	start_temperature: 27,
	peak_temperature: 1221.7,
};

const DETAILS = /Glaze|Drying|1222|1221|100\.4|27\.0/u;

/** What the last firing's card shows, and any firing's details on the page. */
function lastFiringCard() {
	const card = screen
		.getByText("Last firing")
		.closest<HTMLElement>('[data-slot="card"]');
	const shown = within(card as HTMLElement);
	return {
		details: DETAILS.exec(document.body.textContent ?? "")?.[0],
		headings: shown.getAllByRole("heading").map((node) => node.textContent),
		lists: shown.queryAllByRole("list").length,
		charts: shown.queryAllByRole("slider").length,
		terms: shown.getAllByRole("term").map((node) => node.textContent),
	};
}

const NO_DETAILS = {
	details: undefined,
	headings: ["Last firing"],
	lists: 0,
	charts: 0,
	terms: ["Ended"],
};

const NOT_ENDED = {
	outcome: null,
	ended_at: null,
	peak_temperature: null,
	cooling: null,
};

const localEnd = new Date(
	lastCooling.last_firing.ended_at * 1000
).toLocaleString();

const OUTCOMES = [
	[lastCooling, "Completed", "Heater off. Keep the kiln closed."],
	[ready, "Cancelled", "Heater off. Follow your kiln’s opening instructions."],
	[
		fault,
		"Fault shutdown",
		"Waiting for a valid reading and confirmation that the heater is off.",
	],
] as const;

type LastState = (typeof OUTCOMES)[number][0];

const BAD_REPLIES: [string, (state: LastState) => Promise<Response>][] = [
	["never answers", () => new Promise(() => undefined)],
	["answers HTTP 500", async () => new Response(null, { status: 500 })],
	["can't be reached", () => Promise.reject(new TypeError("offline"))],
	["has no record", async () => noRecord()],
	[
		"sends another id",
		async (state) => Response.json({ ...OTHER, ...state.last_firing, id: 5 }),
	],
	[
		"sends another end",
		async (state) =>
			Response.json({
				...OTHER,
				...state.last_firing,
				ended_at: state.last_firing.ended_at + 1,
			}),
	],
	[
		"sends another outcome",
		async (state) =>
			Response.json({
				...OTHER,
				...state.last_firing,
				outcome:
					state.last_firing.outcome === "cancelled" ? "fault" : "cancelled",
			}),
	],
	[
		"sends a firing that hasn't ended",
		async () => Response.json({ ...OTHER, ...NOT_ENDED }),
	],
];

test.each(
	OUTCOMES.flatMap(([state, badge, advice]) =>
		BAD_REPLIES.map(
			([failure, reply]) => [badge, failure, state, advice, reply] as const
		)
	)
)(
	"shows %s and the opening advice when /kiln/firing %s",
	async (badge, failure, state, advice, reply) => {
		vi.useFakeTimers();
		renderStatus(
			async () => Response.json(state),
			undefined,
			() => reply(state)
		);
		const expectState = () => {
			expect(screen.getByText(badge)).toBeDefined();
			expect(screen.getByText(advice)).toBeDefined();
			expect(screen.getByText(localEnd)).toBeDefined();
			expect(screen.getByText("Connected")).toBeDefined();
			expect(screen.queryByRole("alert")).toBeNull();
			expect(lastFiringCard()).toEqual(NO_DETAILS);
		};
		await act(() => vi.advanceTimersByTimeAsync(10));
		expectState();
		// Past every retry.
		await act(() => vi.advanceTimersByTimeAsync(30_000));
		expectState();
		const waiting = failure === "never answers";
		expect(
			screen.getByText(
				waiting ? "Loading firing details…" : "Firing details unavailable."
			)
		).toBeDefined();
		expect(
			screen.queryAllByRole("button", { name: "Retry loading details" })
		).toHaveLength(waiting ? 0 : 1);
	}
);

test.each(OUTCOMES)(
	"retrying after a failure loads the details of %#",
	async (state, badge) => {
		vi.useFakeTimers();
		const read = vi
			.fn()
			.mockResolvedValueOnce(noRecord())
			.mockImplementation(async () => Response.json(endedRecord(state)));
		renderStatus(async () => Response.json(state), undefined, read);
		await act(() => vi.advanceTimersByTimeAsync(100));
		expect(lastFiringCard()).toEqual(NO_DETAILS);
		fireEvent.click(
			screen.getByRole("button", { name: "Retry loading details" })
		);
		await act(() => vi.advanceTimersByTimeAsync(100));
		expect(screen.getByText(badge)).toBeDefined();
		expect(screen.getByRole("heading", { name: "Drying" })).toBeDefined();
		expect(lastFiringCard().terms.slice(0, 4)).toEqual([
			"Started",
			"Ended",
			"Start temperature",
			"Peak temperature",
		]);
		expect(screen.getByText("20.0 °C")).toBeDefined();
		expect(screen.getByText("100.4 °C")).toBeDefined();
		expect(screen.getByRole("list", { name: "Schedule steps" })).toBeDefined();
		expect(screen.getByRole("slider")).toBeDefined();
	}
);

test("shows the details of a firing without a trace, but no measured line", async () => {
	const { ended_at, id, outcome } = recordedNoTrace;
	renderStatus(
		async () =>
			Response.json({ ...ready, last_firing: { ended_at, id, outcome } }),
		undefined,
		async () => Response.json(recordedNoTrace)
	);
	expect(await screen.findByRole("heading", { name: "Drying" })).toBeDefined();
	expect(screen.getByText("21.0 °C")).toBeDefined();
	expect(screen.getByRole("list", { name: "Schedule steps" })).toBeDefined();
	expect(screen.queryByText("Measured")).toBeNull();
	expect(screen.queryByRole("slider")).toBeNull();
});

test.each([
	["fails", async () => noRecord()],
	["is slow", () => new Promise<Response>(() => undefined)],
])(
	"drops an untimed firing's details with the first reading after a gap, even if the next read %s",
	async (_, reply) => {
		vi.useFakeTimers();
		const last_firing = { ...lastCooling.last_firing, ended_at: 0 };
		const kiln = {
			/** How far the clock jumps before the kiln answers, in ms. */
			jump: 0,
			record: async (): Promise<Response> =>
				Response.json({ ...OTHER, ...last_firing, started_at: 0 }),
			temperature: 90,
		};
		const reads = vi.fn(() => kiln.record());
		const commits: string[] = [];
		renderStatus(
			() => {
				// As when the browser sleeps with a poll in flight: no timer runs, so
				// nothing renders between the two readings.
				vi.setSystemTime(Date.now() + kiln.jump);
				return Promise.resolve(
					Response.json({
						...lastCooling,
						last_firing,
						temperature: kiln.temperature,
					})
				);
			},
			undefined,
			reads,
			(text) => commits.push(text)
		);
		// Kept, and not read again, while the readings carry on.
		await act(() => vi.advanceTimersByTimeAsync(60_100));
		expect(screen.getByRole("heading", { name: "Glaze" })).toBeDefined();
		expect(reads).toHaveBeenCalledTimes(1);

		// The kiln restarted, fired again and was stopped again while unseen.
		kiln.jump = LIVE_READING_LIMIT;
		kiln.record = reply;
		kiln.temperature = 77;
		commits.length = 0;
		await act(() => vi.advanceTimersByTimeAsync(5000));
		// The gap was never on show: the old reading gives way to the new one.
		expect(commits.filter((text) => !text.includes("Last firing"))).toEqual([]);
		const [first] = commits.filter((text) => text.includes("77.0"));
		expect(first).toContain("Completed");
		expect(
			commits.filter((text) => text.includes("77.0") && DETAILS.test(text))
		).toEqual([]);
		expect(reads).toHaveBeenCalledTimes(2);
		expect(lastFiringCard()).toEqual(NO_DETAILS);
	}
);

test("never shows the running firing's details as the last firing's", async () => {
	const { id, start_temperature, started_at } = recordedCooling;
	vi.useFakeTimers({ now: (started_at + 540) * 1000 });
	const commits: string[] = [];
	const kiln: { record: () => Promise<Response>; state: object } = {
		record: async () =>
			Response.json({
				...OTHER,
				...NOT_ENDED,
				start_temperature,
			}),
		state: {
			...heating,
			id,
			schedule: summary(OTHER.schedule),
			start_temperature,
			started_at,
		},
	};
	renderStatus(
		async () => Response.json(kiln.state),
		undefined,
		() => kiln.record(),
		(text) => commits.push(text)
	);
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(screen.getByText("Step 1 of 1")).toBeDefined();
	kiln.state = lastCooling;
	kiln.record = () => new Promise(() => undefined);
	await act(() => vi.advanceTimersByTimeAsync(5000));
	const after = commits.filter((text) => text.includes("Last firing"));
	expect(after).not.toHaveLength(0);
	expect(after.filter((text) => text.includes("Glaze"))).toEqual([]);
	expect(screen.getByText("Completed")).toBeDefined();
	expect(lastFiringCard()).toEqual(NO_DETAILS);
});

test("forgets an ended firing's details once its id awaits review", async () => {
	vi.useFakeTimers();
	const kiln: { record: () => Promise<Response>; state: object } = {
		record: async () => Response.json({ ...OTHER, ...lastCooling.last_firing }),
		state: lastCooling,
	};
	renderStatus(
		async () => Response.json(kiln.state),
		new QueryClient(),
		() => kiln.record()
	);
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(screen.getByRole("heading", { name: "Glaze" })).toBeDefined();
	const { id } = lastCooling.last_firing;
	kiln.state = { ...interrupted, recovery: { ...interrupted.recovery, id } };
	kiln.record = () => new Promise(() => undefined);
	await act(() => vi.advanceTimersByTimeAsync(5000));
	expect(screen.getByText("Interrupted firing")).toBeDefined();
	// Another firing, but the kiln reports the same id, end and outcome.
	kiln.state = lastCooling;
	await act(() => vi.advanceTimersByTimeAsync(5000));
	expect(lastFiringCard()).toEqual(NO_DETAILS);
});

const { id: LAST_ID } = lastCooling.last_firing;
const UNENDED = [
	["running", { ...heating, id: LAST_ID }],
	[
		"awaiting review",
		{ ...interrupted, recovery: { ...interrupted.recovery, id: LAST_ID } },
	],
] as const;

test.each(
	UNENDED.flatMap(([phase, state]) => [
		[
			phase,
			"is slow",
			state,
			() => new Promise<Response>(() => undefined),
			"Loading firing details…",
			0,
		] as const,
		[
			phase,
			"fails",
			state,
			async () => noRecord(),
			"Firing details unavailable.",
			1,
		] as const,
	])
)(
	"returning to Status after its id was seen %s elsewhere shows none of the old details when the read %s",
	async (_, __, state, reply, text, retries) => {
		vi.useFakeTimers();
		const kiln: { record: () => Promise<Response>; state: object } = {
			record: async () =>
				Response.json({ ...OTHER, ...lastCooling.last_firing }),
			state: lastCooling,
		};
		vi.stubGlobal("fetch", (url: string) => {
			if (url.startsWith("/kiln/firing")) {
				return kiln.record();
			}
			return Promise.resolve(
				Response.json(url === "/kiln/state" ? kiln.state : { schedules: [] })
			);
		});
		const commits: string[] = [];
		const { client, router } = renderApp("/status", (page) =>
			commits.push(page)
		);
		await act(() => vi.advanceTimersByTimeAsync(100));
		expect(screen.getByRole("heading", { name: "Glaze" })).toBeDefined();
		await act(() => router.navigate("/"));
		expect(screen.queryByText("Last firing")).toBeNull();
		// Only the app shell polls now.
		kiln.state = state;
		await act(() => vi.advanceTimersByTimeAsync(5000));
		kiln.state = lastCooling;
		const reads = vi.fn(reply);
		kiln.record = reads;
		await act(() => vi.advanceTimersByTimeAsync(5000));
		expect(reads).not.toHaveBeenCalled();
		commits.length = 0;
		await act(() => router.navigate("/status"));
		const shown = commits.filter((page) => page.includes("Last firing"));
		expect(shown[0]).toContain("Loading firing details…");
		await act(() => vi.advanceTimersByTimeAsync(30_000));
		expect(reads).toHaveBeenCalledTimes(1);
		expect(screen.getByText(text)).toBeDefined();
		expect(
			screen.queryAllByRole("button", { name: "Retry loading details" })
		).toHaveLength(retries);
		expect(commits.filter((page) => page.includes("Glaze"))).toEqual([]);
		expect(lastFiringCard()).toEqual(NO_DETAILS);
		expect(screen.getByText("Completed")).toBeDefined();
		client.clear();
	}
);

test.each(UNENDED)(
	"a read cut off by its id %s can't bring its answer back or block the next",
	async (_, state) => {
		vi.useFakeTimers();
		const old = Promise.withResolvers<Response>();
		const next = Promise.withResolvers<Response>();
		const kiln: { record: () => Promise<Response>; state: object } = {
			record: () => old.promise,
			state: lastCooling,
		};
		const reads = vi.fn(() => kiln.record());
		renderStatus(
			async () => Response.json(kiln.state),
			new QueryClient(),
			reads
		);
		await act(() => vi.advanceTimersByTimeAsync(100));
		expect(reads).toHaveBeenCalledTimes(1);
		kiln.state = state;
		kiln.record = async () => noRecord();
		await act(() => vi.advanceTimersByTimeAsync(5000));
		old.resolve(Response.json({ ...OTHER, ...lastCooling.last_firing }));
		await act(() => vi.advanceTimersByTimeAsync(100));
		kiln.state = lastCooling;
		kiln.record = () => next.promise;
		reads.mockClear();
		await act(() => vi.advanceTimersByTimeAsync(5000));
		expect(lastFiringCard()).toEqual(NO_DETAILS);
		expect(reads).toHaveBeenCalledTimes(1);
		next.resolve(Response.json(recordedCooling));
		await act(() => vi.advanceTimersByTimeAsync(100));
		expect(screen.getByRole("heading", { name: "Drying" })).toBeDefined();
		expect(screen.queryByText("Glaze")).toBeNull();
	}
);

test("keeps live readings from before the last firing's details arrived", async () => {
	const { ended_at } = lastCooling.last_firing;
	vi.useFakeTimers({ now: (ended_at + 700) * 1000 });
	const pending = Promise.withResolvers<Response>();
	const kiln = { state: { ...lastCooling, temperature: 80 } as object };
	renderStatus(
		async () => Response.json(kiln.state),
		undefined,
		() => pending.promise
	);
	await act(() => vi.advanceTimersByTimeAsync(100));
	// The sensor stops, so nothing after the first reading adds to the line.
	kiln.state = {
		...lastCooling,
		temperature: null,
		opening: { ...lastCooling.opening, phase: "unknown", valid_for_ms: 0 },
	};
	await act(() => vi.advanceTimersByTimeAsync(5000));
	expect(lastFiringCard()).toEqual(NO_DETAILS);
	pending.resolve(Response.json(recordedCooling));
	await act(() => vi.advanceTimersByTimeAsync(100));
	// 700 s after the end is 1245 s after the start.
	const at = localTimeFormatter(recordedCooling.started_at, 1265).full(1245);
	expect(measuredReading()).toBe(`Cooling · ${at} · 80 °C`);
});

test.each([
	["start", { started_at: 0 }],
	["end", { ended_at: 0 }],
])(
	"draws no live line without the time of the last firing's %s",
	async (_, untimed) => {
		vi.useFakeTimers({ now: (recordedCooling.started_at + 1300) * 1000 });
		const record = { ...recordedCooling, ...untimed };
		const { ended_at } = record;
		renderStatus(
			async () =>
				Response.json({
					...lastCooling,
					last_firing: { ...lastCooling.last_firing, ended_at },
				}),
			undefined,
			async () => Response.json(record)
		);
		await act(() => vi.advanceTimersByTimeAsync(5100));
		expect(measuredReading()).toMatch(LAST_SAMPLE);
	}
);

test("draws the last firing's plan, record and cooling, then live readings", async () => {
	const { started_at } = recordedCooling;
	vi.useFakeTimers({ now: (started_at + 1200) * 1000 });
	let state = { ...lastCooling, temperature: 81.4 };
	const record = vi.fn(async () => Response.json(recordedCooling));
	renderStatus(async () => Response.json(state), undefined, record);
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(screen.getByText("Local time")).toBeDefined();
	expect(measuredReading()).toContain("81.4 °C");
	state = { ...state, temperature: 81 };
	await act(() => vi.advanceTimersByTimeAsync(5000));
	expect(measuredReading()).toContain("81 °C");
	expect(record).toHaveBeenCalledTimes(1);
	expect(screen.queryByText(CLEARS)).toBeNull();
});

test("times the last firing's chart from its start without a synced clock", async () => {
	const untimed = {
		...lastCooling,
		last_firing: { ...lastCooling.last_firing, ended_at: 0 },
	};
	renderStatus(
		async () => Response.json(untimed),
		undefined,
		async () => Response.json({ ...endedRecord(untimed), started_at: 0 })
	);
	expect(await screen.findByText("Elapsed time")).toBeDefined();
	expect(measuredReading()).toMatch(LAST_SAMPLE);
	expect(measuredReading()).toContain("19m");
});

test.each([
	["no record", async () => noRecord()],
	[
		"a plan out of range",
		async () =>
			Response.json({
				...recordedCooling,
				schedule: { name: "Drying", steps: [[0, 100, 1]] },
			}),
	],
])("leaves the last firing's card alone with %s", async (_, record) => {
	vi.useFakeTimers();
	renderStatus(async () => Response.json(lastCooling), undefined, record);
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(screen.getByText("Last firing")).toBeDefined();
	expect(screen.queryByRole("list", { name: "Schedule steps" })).toBeNull();
	expect(screen.getByText("Firing details unavailable.")).toBeDefined();
	expect(screen.queryByRole("slider")).toBeNull();
	expect(screen.queryByText("Measured")).toBeNull();
});

test("tops the record up when the firing ends", async () => {
	const { id, schedule, started_at } = recordedCooling;
	vi.useFakeTimers({ now: (started_at + 540) * 1000 });
	const firing = {
		...heating,
		id,
		schedule: summary(schedule),
		started_at,
		start_temperature: 20,
	};
	const kiln: { record: object; state: object } = {
		record: { ...recordedCooling, cooling: null },
		state: firing,
	};
	const requests: string[] = [];
	renderStatus(
		async () => Response.json(kiln.state),
		undefined,
		(url) => {
			requests.push(url);
			return Promise.resolve(Response.json(kiln.record));
		}
	);
	await act(() => vi.advanceTimersByTimeAsync(100));
	kiln.state = lastCooling;
	kiln.record = { ...recordedCooling, samples: [100] };
	await act(() => vi.advanceTimersByTimeAsync(5000));
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(screen.getByText("Last firing")).toBeDefined();
	expect(screen.getByRole("slider")).toBeDefined();
	expect(requests).toEqual(["/kiln/firing?since=0", "/kiln/firing?since=9"]);
});

test("draws the recorded line, broken at its gaps", async () => {
	layOutChart();
	vi.useFakeTimers({ now: (heating.started_at + 1000) * 1000 });
	const firing = { ...heating, id: recordedGap.id, temperature: null };
	renderStatus(
		async () => Response.json(firing),
		undefined,
		async () => Response.json(recordedGap)
	);
	await act(() => vi.advanceTimersByTimeAsync(100));
	// Four samples, three missing, then two. No reading, so no live line.
	expect(measuredPaths().map(stretches)).toEqual([[4, 2]]);
});

test("draws the cooling on from the firing, broken at its gap", async () => {
	layOutChart();
	renderStatus(
		async () =>
			Response.json({
				...lastCooling,
				temperature: null,
				opening: { ...lastCooling.opening, phase: "unknown", valid_for_ms: 0 },
			}),
		undefined,
		async () => Response.json(recordedCooling)
	);
	await screen.findByText("Measured");
	// They meet at the first cooling sample.
	expect(measuredPaths().map(stretches)).toEqual([[11]]);
	expect(measuredPaths("cooling").map(stretches)).toEqual([[4, 1]]);
	expect(dots()).toEqual([]);
	expect(screen.getByText("Cooling")).toBeDefined();
});

/** The small dots on samples with no neighbours, by colour. */
function dots() {
	return [
		...screen
			.getByRole("slider")
			.querySelectorAll('.recharts-reference-dot-dot[r="3"]'),
	].map((dot) => dot.getAttribute("fill"));
}

test.each([
	["the firing's last sample", [20, 50, null], [100, 99, 98], [2], [3], []],
	["the cooling's first sample", [20, 50, 90], [null, 99, 98], [3], [2], []],
	[
		"every sample around a lone one of each",
		[20, null, 50, null],
		[null, 99, null, 97, 96],
		[1, 1],
		[1, 2],
		["measured", "measured", "cooling"],
	],
] as const)(
	"leaves a gap between the firing and its cooling without %s",
	async (_, samples, coolingSamples, firing, after, alone) => {
		layOutChart();
		renderStatus(
			async () =>
				Response.json({
					...lastCooling,
					temperature: null,
					opening: {
						...lastCooling.opening,
						phase: "unknown",
						valid_for_ms: 0,
					},
				}),
			undefined,
			async () =>
				Response.json({
					...recordedCooling,
					samples,
					cooling: { ...recordedCooling.cooling, samples: coolingSamples },
				})
		);
		await screen.findByText("Measured");
		expect(measuredPaths().map(stretches)).toEqual([firing]);
		expect(measuredPaths("cooling").map(stretches)).toEqual([after]);
		expect(dots()).toEqual(alone.map((line) => `var(--color-${line})`));
	}
);

test("draws live cooling readings in the cooling colour", async () => {
	layOutChart();
	const { started_at } = recordedCooling;
	vi.useFakeTimers({ now: (started_at + 600) * 1000 });
	const record = { ...recordedCooling, cooling: null };
	renderStatus(
		async () => Response.json({ ...lastCooling, temperature: 98 }),
		undefined,
		// The kiln's record of the end hasn't arrived.
		async () => Response.json(record)
	);
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(measuredPaths().map(stretches)).toEqual([[10]]);
	expect(measuredPaths("cooling").map(stretches)).toEqual([[2]]);
	expect(measuredReading()).toMatch(COOLING_98);
});

test("ends the cooling line at the first reading ready to open", async () => {
	const { started_at } = recordedCooling;
	vi.useFakeTimers({ now: (started_at + 1200) * 1000 });
	const kiln = { state: { ...lastCooling, temperature: 50.1 } };
	renderStatus(
		async () => Response.json(kiln.state),
		undefined,
		async () => Response.json(recordedCooling)
	);
	await act(() => vi.advanceTimersByTimeAsync(100));
	const opening = { ...lastCooling.opening, phase: "ready" };
	kiln.state = { ...lastCooling, opening, temperature: 49.9 };
	await act(() => vi.advanceTimersByTimeAsync(5000));
	expect(measuredReading()).toContain("49.9 °C");
	kiln.state = { ...lastCooling, opening, temperature: 30 };
	await act(() => vi.advanceTimersByTimeAsync(300_000));
	expect(measuredReading()).toContain("49.9 °C");
});

test("adds nothing to a cooling the kiln recorded to the end", async () => {
	const { started_at } = recordedCooling;
	vi.useFakeTimers({ now: (started_at + 40_000) * 1000 });
	renderStatus(
		async () =>
			Response.json({
				...lastCooling,
				opening: { ...lastCooling.opening, phase: "ready" },
				temperature: 20,
			}),
		undefined,
		async () =>
			Response.json({
				...recordedCooling,
				cooling: { ...recordedCooling.cooling, samples: [100.1, 49.8] },
			})
	);
	await act(() => vi.advanceTimersByTimeAsync(5100));
	expect(measuredReading()).toContain("49.8 °C");
});

test("drops the live line when a new firing reuses the id", async () => {
	vi.useFakeTimers({ now: (heating.started_at + 12_000) * 1000 });
	const kiln = {
		state: { ...heating, temperature: heating.temperature as number | null },
	};
	renderStatus(
		async () => Response.json(kiln.state),
		undefined,
		() => planOnly(kiln.state)()
	);
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(screen.getByText("Measured")).toBeDefined();
	kiln.state = {
		...heating,
		started_at: heating.started_at + 12_000,
		temperature: null,
	};
	await act(() => vi.advanceTimersByTimeAsync(5000));
	expect(screen.getByRole("slider")).toBeDefined();
	expect(screen.queryByText("Measured")).toBeNull();
});

test("retries a missing plan without polling the record or losing Stop", async () => {
	vi.useFakeTimers();
	const read = vi
		.fn()
		.mockResolvedValueOnce(noRecord())
		.mockResolvedValueOnce(Response.json(recordedRunning));
	renderStatus(async () => Response.json(heating), undefined, read);
	await act(() => vi.advanceTimersByTimeAsync(15_000));
	expect(read).toHaveBeenCalledTimes(1);
	const stop = screen.getByRole("button", { name: "Stop firing" });
	fireEvent.click(screen.getByRole("button", { name: "Retry loading steps" }));
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(read.mock.calls).toEqual([
		["/kiln/firing?since=0"],
		["/kiln/firing?since=0"],
	]);
	expect(screen.getByText("Step 1 of 3")).toBeDefined();
	expect(screen.getByRole("button", { name: "Stop firing" })).toBe(stop);
});

test("a changed steps hash drops the cached plan and reads the replacement in full", async () => {
	vi.useFakeTimers();
	const replacement = {
		...recordedRunning,
		schedule: { name: heating.schedule.name, steps: [[100, 900, 20]] },
	};
	let state = heating;
	const pending = Promise.withResolvers<Response>();
	const record = vi
		.fn()
		.mockResolvedValueOnce(Response.json(recordedRunning))
		.mockReturnValueOnce(pending.promise);
	renderStatus(async () => Response.json(state), undefined, record);
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(screen.getByText("Step 1 of 3")).toBeDefined();
	state = {
		...heating,
		schedule: summary(replacement.schedule),
		temperature: 320,
	};
	await act(() => vi.advanceTimersByTimeAsync(5000));
	expect(screen.getByText("320.0")).toBeDefined();
	expect(screen.getByText("Loading schedule steps…")).toBeDefined();
	expect(screen.queryByRole("list", { name: "Schedule steps" })).toBeNull();
	expect(screen.queryByRole("slider")).toBeNull();
	expect(record.mock.calls).toEqual([
		["/kiln/firing?since=0"],
		["/kiln/firing?since=0"],
	]);
	pending.resolve(Response.json(replacement));
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(screen.getByText("Step 1 of 1")).toBeDefined();
});

test.each([undefined, -1, 1.5, 2 ** 32])(
	"rejects an invalid state steps hash %s",
	async (steps_hash) => {
		renderStatus(async () =>
			Response.json({
				...heating,
				schedule: { ...heating.schedule, steps_hash },
			})
		);
		expect(await screen.findByText("Disconnected")).toBeDefined();
	}
);

test("a late record cannot supply steps after the hash changes", async () => {
	vi.useFakeTimers();
	const late = Promise.withResolvers<Response>();
	let state = heating;
	const record = vi
		.fn()
		.mockReturnValueOnce(late.promise)
		.mockResolvedValueOnce(noRecord());
	renderStatus(async () => Response.json(state), undefined, record);
	await act(() => vi.advanceTimersByTimeAsync(100));
	state = {
		...heating,
		schedule: { ...heating.schedule, steps_hash: stepsHash([[100, 900, 20]]) },
	};
	await act(() => vi.advanceTimersByTimeAsync(5000));
	late.resolve(Response.json(recordedRunning));
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(screen.getByText("Schedule steps unavailable.")).toBeDefined();
	expect(screen.queryByRole("list", { name: "Schedule steps" })).toBeNull();
	expect(screen.queryByRole("slider")).toBeNull();
	expect(record).toHaveBeenCalledTimes(2);
});

test("shows an untimed firing's steps and plan without its recorded line", async () => {
	layOutChart();
	renderStatus(
		async () => Response.json(unsynced),
		undefined,
		async () =>
			Response.json({ ...recordedRunning, id: unsynced.id, started_at: 0 })
	);
	expect(await screen.findByText("Step 1 of 3")).toBeDefined();
	expect(screen.getByRole("list", { name: "Schedule steps" })).toBeDefined();
	expect(
		screen.getByText("measured temperature on the chart are unavailable", {
			exact: false,
		})
	).toBeDefined();
	expect(measuredPaths()).toEqual([]);
	expect(screen.queryByText("Measured")).toBeNull();
});

test("an untimed firing's end shows only the record read after it", async () => {
	vi.useFakeTimers();
	const { id, schedule, start_temperature } = recordedCooling;
	const ended = Promise.withResolvers<Response>();
	const kiln: { state: object } = {
		state: {
			...unsynced,
			id,
			schedule: summary(schedule),
			start_temperature,
		},
	};
	const record = vi
		.fn()
		.mockResolvedValueOnce(
			Response.json({ ...recordedCooling, started_at: 0, cooling: null })
		)
		.mockReturnValueOnce(ended.promise);
	renderStatus(async () => Response.json(kiln.state), undefined, record);
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(screen.getByRole("slider")).toBeDefined();
	kiln.state = {
		...lastCooling,
		last_firing: { ...lastCooling.last_firing, ended_at: 0 },
	};
	await act(() => vi.advanceTimersByTimeAsync(5000));
	expect(screen.getByText("Last firing")).toBeDefined();
	expect(record).toHaveBeenCalledTimes(2);
	expect(lastFiringCard()).toEqual(NO_DETAILS);
	ended.resolve(
		Response.json({ ...recordedCooling, started_at: 0, ended_at: 0 })
	);
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(measuredReading()).toMatch(LAST_SAMPLE);
	expect(record.mock.calls).toEqual([
		["/kiln/firing?since=0"],
		["/kiln/firing?since=0"],
	]);
});

test("ends the cooling line at the threshold when the record arrives later", async () => {
	const { started_at } = recordedCooling;
	vi.useFakeTimers({ now: (started_at + 1200) * 1000 });
	const pending = Promise.withResolvers<Response>();
	const opening = { ...lastCooling.opening, phase: "ready" };
	const kiln = { state: { ...lastCooling, opening, temperature: 49.9 } };
	renderStatus(
		async () => Response.json(kiln.state),
		undefined,
		() => pending.promise
	);
	await act(() => vi.advanceTimersByTimeAsync(100));
	kiln.state = { ...kiln.state, temperature: 49.8 };
	await act(() => vi.advanceTimersByTimeAsync(5000));
	expect(screen.getByText("49.8")).toBeDefined();
	expect(screen.getByText("Loading firing details…")).toBeDefined();
	pending.resolve(Response.json(recordedCooling));
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(measuredReading()).toContain("49.9 °C");
});

test("starts the cooling line again when the same firing ends again", async () => {
	const { started_at } = recordedCooling;
	vi.useFakeTimers({ now: (started_at + 1200) * 1000 });
	const opening = { ...lastCooling.opening, phase: "ready" };
	const kiln = { state: { ...lastCooling, opening, temperature: 49.9 } };
	renderStatus(
		async () => Response.json(kiln.state),
		undefined,
		async () => Response.json(endedRecord(kiln.state))
	);
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(measuredReading()).toContain("49.9 °C");
	const { last_firing } = lastCooling;
	kiln.state = {
		...kiln.state,
		last_firing: { ...last_firing, ended_at: last_firing.ended_at + 60 },
		temperature: 49.5,
	};
	await act(() => vi.advanceTimersByTimeAsync(5100));
	expect(measuredReading()).toContain("49.5 °C");
});

test.each([
	["the steps of a running firing", "loads", heating, recordedRunning],
	["the steps of a running firing", "fails", heating, undefined],
	["the details of the last firing", "loads", lastCooling, recordedCooling],
	["the details of the last firing", "fails", lastCooling, undefined],
])(
	"retrying %s focuses the page heading when it %s",
	async (_, __, state, record) => {
		vi.useFakeTimers();
		const missing = state === heating ? "steps" : "details";
		const answer = Promise.withResolvers<Response>();
		const read = vi
			.fn()
			.mockResolvedValueOnce(noRecord())
			.mockReturnValueOnce(answer.promise);
		renderStatus(async () => Response.json(state), undefined, read);
		await act(() => vi.advanceTimersByTimeAsync(100));
		const retry = screen.getByRole("button", {
			name: `Retry loading ${missing}`,
		});
		retry.focus();
		fireEvent.click(retry);
		const heading = screen.getByRole("heading", { name: "Status" });
		await act(() => vi.advanceTimersByTimeAsync(100));
		expect(
			screen.getByText(
				state === heating
					? "Loading schedule steps…"
					: "Loading firing details…"
			)
		).toBeDefined();
		expect(document.activeElement).toBe(heading);
		answer.resolve(record ? Response.json(record) : noRecord());
		await act(() => vi.advanceTimersByTimeAsync(100));
		expect(read).toHaveBeenCalledTimes(2);
		expect(
			record
				? screen.getByRole("list", { name: "Schedule steps" })
				: screen.getByRole("button", { name: `Retry loading ${missing}` })
		).toBeDefined();
		expect(document.activeElement).toBe(heading);
	}
);

const UNAVAILABLE = "Cooling rate unavailable";
const RATE = /^(?:Cooling at|Cooling rate|Temperature (?:steady|rising))/u;

/** `count` cooling samples falling by `rate` °C/h. */
const cooled = (count: number, rate = 90) =>
	Array.from({ length: count }, (_, index) => 600 - (index * rate) / 30);

/** A kiln cooling from the recorded firing, 20 minutes after it ended. */
function coolingKiln(
	samples: (number | null)[],
	{
		state = { ...lastCooling, temperature: 560 } as object,
		startedAt = recordedCooling.started_at,
	} = {}
) {
	const { ended_at } = lastCooling.last_firing;
	vi.useFakeTimers({ now: (ended_at + 1200) * 1000 });
	const kiln = {
		down: false as boolean,
		reads: [] as string[],
		/** Undefined for a kiln that has no record. */
		samples: samples as (number | null)[] | undefined,
		state,
	};
	/** How the firing it last reported ended. */
	let last: object = lastCooling.last_firing;
	renderStatus(
		() =>
			kiln.down
				? Promise.reject(new TypeError("offline"))
				: Promise.resolve(Response.json(kiln.state)),
		undefined,
		(url) => {
			kiln.reads.push(url);
			if (!kiln.samples) {
				return Promise.resolve(noRecord());
			}
			// Always the whole record's shape, with the samples from `since` on.
			const since = Number(url.split("=")[1]);
			const { length } = recordedCooling.samples;
			last = (kiln.state as typeof lastCooling).last_firing ?? last;
			return Promise.resolve(
				Response.json({
					...recordedCooling,
					...last,
					started_at: startedAt,
					samples: recordedCooling.samples.slice(since),
					cooling: {
						...recordedCooling.cooling,
						samples: kiln.samples.slice(Math.max(0, since - length)),
					},
				})
			);
		}
	);
	return kiln;
}

const pass = (ms = 100) => act(() => vi.advanceTimersByTimeAsync(ms));

test.each(["completed", "cancelled"])(
	"shows the cooling rate after a firing that was %s",
	async (outcome) => {
		const last_firing = { ...lastCooling.last_firing, outcome };
		coolingKiln(cooled(8), { state: { ...lastCooling, last_firing } });
		await pass();
		const rate = screen.getByText("Cooling at 90 °C/h");
		expect(rate.closest('[data-slot="card"]')?.textContent).toContain(
			"Current temperature"
		);
		// Not read out on every update.
		expect(rate.closest("[aria-live], [role=status]")).toBeNull();
	}
);

test.each([
	["steady", cooled(8, 3), "Temperature steady"],
	["rising", cooled(8, -40), "Temperature rising"],
	["measured too few times", cooled(4), UNAVAILABLE],
	["missing its newest sample", [...cooled(8), null], UNAVAILABLE],
])("says when the temperature is %s", async (_, samples, text) => {
	coolingKiln(samples);
	await pass();
	expect(screen.getByText(RATE).textContent).toBe(text);
});

test("refreshes the rate every 2 minutes while cooling, then stops", async () => {
	const kiln = coolingKiln(cooled(4));
	await pass();
	expect(screen.getByText(UNAVAILABLE)).toBeDefined();
	kiln.samples = cooled(5);
	await pass(115_000);
	expect(kiln.reads).toHaveLength(1);
	await pass(10_000);
	expect(kiln.reads).toEqual(["/kiln/firing?since=0", "/kiln/firing?since=14"]);
	expect(screen.getByText("Cooling at 90 °C/h")).toBeDefined();
	kiln.state = {
		...lastCooling,
		opening: { ...lastCooling.opening, phase: "ready" },
		temperature: 49,
	};
	await pass(300_000);
	expect(screen.queryByText(RATE)).toBeNull();
	expect(kiln.reads).toHaveLength(2);
});

test("a slow refresh holds up neither the readings nor the rate", async () => {
	const kiln = coolingKiln(cooled(8));
	await pass();
	const answer = fetch;
	const slow: string[] = [];
	vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
		if (url.startsWith("/kiln/firing")) {
			slow.push(url);
			return new Promise(() => undefined);
		}
		return answer(url, init);
	});
	kiln.state = { ...lastCooling, temperature: 551 };
	await pass(130_000);
	expect(slow).toHaveLength(1);
	expect(screen.getByText("551.0")).toBeDefined();
	expect(screen.getByText("Connected")).toBeDefined();
	expect(screen.getByText("Cooling at 90 °C/h")).toBeDefined();
});

test("withdraws the rate once the record is over 5 minutes old", async () => {
	const kiln = coolingKiln(cooled(8));
	await pass();
	kiln.samples = undefined;
	await pass(295_000);
	expect(screen.getByText("Cooling at 90 °C/h")).toBeDefined();
	await pass(10_000);
	expect(screen.getByText(UNAVAILABLE)).toBeDefined();
	kiln.samples = cooled(10);
	await pass(120_000);
	expect(screen.getByText("Cooling at 90 °C/h")).toBeDefined();
});

test("withdraws the rate while disconnected, then hides it with the advisory", async () => {
	const kiln = coolingKiln(cooled(8));
	await pass();
	kiln.down = true;
	await pass(5000);
	expect(screen.getByText("Disconnected")).toBeDefined();
	expect(screen.getByText(UNAVAILABLE)).toBeDefined();
	await pass(30_000);
	expect(screen.queryByText(RATE)).toBeNull();
});

test("hides the rate on a sensor fault", async () => {
	const kiln = coolingKiln(cooled(8));
	await pass();
	kiln.state = {
		...lastCooling,
		temperature: null,
		opening: { ...lastCooling.opening, phase: "unknown", valid_for_ms: 0 },
	};
	await pass(5000);
	expect(screen.getByText("Sensor not ready")).toBeDefined();
	expect(screen.queryByText(RATE)).toBeNull();
});

test("a new firing hides the rate, and its cooling starts without one", async () => {
	const kiln = coolingKiln(cooled(8));
	await pass();
	kiln.state = { ...heating, temperature: 550 };
	await pass(5000);
	expect(screen.queryByText(RATE)).toBeNull();
	// The same firing resumed and ended again: only the end differs.
	const { last_firing } = lastCooling;
	kiln.samples = [550];
	kiln.state = {
		...lastCooling,
		last_firing: { ...last_firing, ended_at: last_firing.ended_at + 1300 },
	};
	await pass(5000);
	expect(screen.getByText(UNAVAILABLE)).toBeDefined();
});

test("doesn't give a rate without the firing's start time", async () => {
	const last_firing = { ...lastCooling.last_firing, ended_at: 0 };
	const kiln = coolingKiln(cooled(8), {
		startedAt: 0,
		state: { ...lastCooling, last_firing },
	});
	await pass(300_000);
	expect(screen.getByText(UNAVAILABLE)).toBeDefined();
	expect(kiln.reads).toHaveLength(1);
	expect(measuredReading()).toContain("579 °C");
});

test("a hot kiln without a last firing shows no rate", async () => {
	coolingKiln(cooled(8), {
		state: { ...idle, opening: lastCooling.opening, temperature: 300 },
	});
	await pass();
	expect(screen.getByText("300.0")).toBeDefined();
	expect(screen.queryByText(RATE)).toBeNull();
});

/** A kiln `elapsed` seconds into a firing that heats 1 °C every 50 s. */
function firingKiln(elapsed: number) {
	vi.useFakeTimers({ now: (heating.started_at + elapsed) * 1000 });
	const seconds = () => Math.floor(Date.now() / 1000) - heating.started_at;
	const kiln = {
		cancels: 0,
		pages: [] as AbortSignal[],
		reads: [] as string[],
		/** How the kiln answers a read of the record, if not with it. */
		reply: undefined as (() => Promise<Response>) | undefined,
	};
	vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
		if (url === "/kiln/state") {
			return Promise.resolve(
				Response.json({ ...heating, temperature: 20 + seconds() / 50 })
			);
		}
		if (url === "/kiln/schedule/cancel") {
			kiln.cancels += 1;
			return Promise.resolve(Response.json({ status: "ok" }));
		}
		kiln.reads.push(url);
		kiln.pages.push(init.signal as AbortSignal);
		if (kiln.reply) {
			return kiln.reply();
		}
		const samples = Array.from(
			{ length: Math.floor(seconds() / 60) + 1 },
			(_, index) => 20 + (index * 60) / 50
		);
		return Promise.resolve(
			Response.json({
				...recordedRunning,
				samples: samples.slice(Number(url.split("=")[1])),
			})
		);
	});
	render(
		<QueryClientProvider client={new QueryClient()}>
			<MemoryRouter>
				<Status />
			</MemoryRouter>
		</QueryClientProvider>
	);
	return kiln;
}

/** The points of a drawn line without breaks. */
const drawn = (path = "") =>
	path
		.slice(1)
		.split("L")
		.map((point) => point.split(",").map(Number));

test("joins the live line to the record across a poll during a firing", async () => {
	layOutChart();
	const kiln = firingKiln(310);
	await pass();
	expect(measuredPaths().map(stretches)).toEqual([[6], [2]]);
	await pass(115_000);
	const before = measuredPaths();
	expect(kiln.reads).toEqual(["/kiln/firing?since=0"]);
	await pass(5000);
	expect(kiln.reads).toEqual(["/kiln/firing?since=0", "/kiln/firing?since=5"]);
	const after = measuredPaths();
	// Two more samples, at 360 and 420 s, and one unbroken live line from there.
	expect(after.map(stretches)).toEqual([[8], [2]]);
	expect(stretches(before[0])).toEqual([6]);
	const [recorded = [], live = []] = after.map(drawn);
	expect(live[0]).toEqual(recorded.at(-1));
	const line = [...recorded, ...live.slice(1)];
	const times = line.map(([x]) => x);
	expect(times).toEqual([...new Set(times)].sort((a = 0, b = 0) => a - b));
	const heights = line.map(([, y]) => y);
	expect(heights).toEqual([...heights].sort((a = 0, b = 0) => b - a));
	expect(dots()).toEqual([]);
	expect(measuredReading()).toContain("28.6 °C");
	expect(screen.getByText("Step 1 of 3")).toBeDefined();
	// The rate is only for cooling.
	expect(screen.queryByText(RATE)).toBeNull();
});

test("a failed poll during a firing keeps the line, the readings and Stop", async () => {
	layOutChart();
	const kiln = firingKiln(310);
	await pass();
	const [recorded] = measuredPaths();
	kiln.reply = async () => noRecord();
	await pass(125_000);
	expect(kiln.reads).toHaveLength(2);
	expect(stretches(measuredPaths()[0])).toEqual(stretches(recorded));
	expect(measuredPaths()).toHaveLength(2);
	expect(screen.getByText("Connected")).toBeDefined();
	expect(screen.queryByRole("alert")).toBeNull();
	expect(
		screen.getByRole("button", { name: "Stop firing" }).matches(":disabled")
	).toBe(false);
});

test("Stop cancels a slow poll during a firing without waiting for it", async () => {
	const kiln = firingKiln(310);
	await pass();
	kiln.reply = () => new Promise(() => undefined);
	await pass(121_000);
	expect(kiln.reads).toHaveLength(2);
	expect(kiln.pages[1]?.aborted).toBe(false);
	fireEvent.click(screen.getByRole("button", { name: "Stop firing" }));
	fireEvent.click(
		within(screen.getByRole("alertdialog")).getByRole("button", {
			name: "Stop firing",
		})
	);
	await pass(0);
	expect(kiln.cancels).toBe(1);
	expect(kiln.pages[1]?.aborted).toBe(true);
});

// The kiln's last sample is at the opening threshold, where it stops for good.
const FINISHED = [55, 54, 53, 52, 51, 50];
const rebounded = { ...lastCooling, temperature: 51 };

const status = () => ({
	coolingLines: measuredPaths("cooling").map(stretches),
	inspected: measuredReading()?.split(" · ").at(-1),
	rate: screen.getByText(RATE).textContent,
	warning: screen.queryByText("Heater off. Keep the kiln closed.") !== null,
});
// The recorded cooling with no live line after it. The advisory still warns.
const FINISHED_STATUS = {
	coolingLines: [[6]],
	inspected: "50 °C",
	rate: UNAVAILABLE,
	warning: true,
};

test("a finished record gives no rate or live line once the kiln warms again", async () => {
	layOutChart();
	const kiln = coolingKiln(FINISHED, { state: rebounded });
	await pass();
	expect(status()).toEqual(FINISHED_STATUS);
	await pass(300_000);
	expect(status()).toEqual(FINISHED_STATUS);
	expect(kiln.reads).toHaveLength(1);
});

test("withdraws the rate when the kiln warms again while on the page", async () => {
	layOutChart();
	const kiln = coolingKiln(FINISHED.slice(0, -1), {
		state: { ...lastCooling, temperature: 50.6 },
	});
	await pass();
	expect(screen.getByText("Cooling at 30 °C/h")).toBeDefined();
	kiln.samples = FINISHED;
	kiln.state = {
		...lastCooling,
		opening: { ...lastCooling.opening, phase: "ready" },
		temperature: 49.9,
	};
	await pass(60_000);
	expect(screen.getByText("Ready to open")).toBeDefined();
	// The live line ends at the threshold before the record does.
	expect(measuredReading()).toContain("49.9 °C");
	expect(kiln.reads).toHaveLength(1);
	kiln.state = rebounded;
	await pass(65_000);
	expect(kiln.reads).toHaveLength(2);
	expect(status()).toEqual(FINISHED_STATUS);
	await pass(300_000);
	expect(status()).toEqual(FINISHED_STATUS);
	expect(kiln.reads).toHaveLength(2);
});

const ESTIMATE = /^Estimated to reach 50 °C ·/u;
const ADVISORY = "Advisory opening threshold · 50 °C";
const KEEP_CLOSED = "Heater off. Keep the kiln closed.";

const estimatedAt = () =>
	screen.queryByText(ESTIMATE)?.querySelector("time")?.dateTime;

test("estimates when the kiln will be cool enough to open", async () => {
	const kiln = coolingKiln(cooled(8));
	await pass();
	const estimate = screen.getByText(ESTIMATE);
	// 569.5 / 90 h × ln(559 / 30) after the newest sample, up to the next
	// quarter hour.
	const at = new Date((recordedCooling.started_at + 68_100) * 1000);
	expect(estimate.textContent).toBe(
		`Estimated to reach 50 °C · ${at.toLocaleString()}`
	);
	expect(estimatedAt()).toBe(at.toISOString());
	const card = estimate.closest('[data-slot="card"]');
	expect(card?.textContent).toContain(KEEP_CLOSED);
	// The estimate names the threshold already.
	expect(screen.queryByText(ADVISORY)).toBeNull();
	// Not read out on every update.
	expect(estimate.closest("[aria-live], [role=status]")).toBeNull();
	// It comes from the record, so readings in between don't move it.
	kiln.state = { ...lastCooling, temperature: 400 };
	await pass(60_000);
	expect(screen.getByText("400.0")).toBeDefined();
	expect(estimatedAt()).toBe(at.toISOString());
	expect(kiln.reads).toHaveLength(1);
});

test("still estimates while the kiln cools too slowly to give a rate", async () => {
	const kiln = coolingKiln(cooled(14, 3));
	await pass();
	expect(screen.getByText(RATE).textContent).toBe("Temperature steady");
	expect(estimatedAt()).toBeUndefined();
	kiln.samples = cooled(15, 3);
	await pass(125_000);
	expect(screen.getByText(RATE).textContent).toBe("Temperature steady");
	expect(estimatedAt()).toBeDefined();
});

test("shows the advisory threshold whenever there's no estimate", async () => {
	const kiln = coolingKiln(cooled(4));
	/** Which of the two lines show, always under the warning. */
	const lines = () => {
		expect(screen.getByText(KEEP_CLOSED)).toBeDefined();
		return [ESTIMATE, ADVISORY].map(
			(line) => screen.queryAllByText(line).length
		);
	};
	await pass();
	expect(lines()).toEqual([0, 1]);
	kiln.samples = cooled(5);
	await pass(125_000);
	expect(lines()).toEqual([1, 0]);
	kiln.samples = [...cooled(5), null];
	await pass(125_000);
	expect(lines()).toEqual([0, 1]);
	kiln.state = {
		...lastCooling,
		opening: { ...lastCooling.opening, phase: "ready" },
		temperature: 49,
	};
	await pass(5000);
	expect(screen.getByText("Ready to open")).toBeDefined();
	expect(screen.queryByText(ESTIMATE)).toBeNull();
	expect(screen.getByText(ADVISORY)).toBeDefined();
});

type CoolingKiln = ReturnType<typeof coolingKiln>;

test.each<[string, (kiln: CoolingKiln) => void, number]>([
	[
		"the kiln is ready to open",
		(kiln) => {
			kiln.state = {
				...lastCooling,
				opening: { ...lastCooling.opening, phase: "ready" },
				temperature: 49,
			};
		},
		5000,
	],
	[
		"the kiln is disconnected",
		(kiln) => {
			kiln.down = true;
		},
		5000,
	],
	[
		"the record is over 5 minutes old",
		(kiln) => {
			kiln.samples = undefined;
		},
		305_000,
	],
	[
		"the sensor fails",
		(kiln) => {
			kiln.state = {
				...lastCooling,
				opening: { ...lastCooling.opening, phase: "unknown", valid_for_ms: 0 },
				temperature: null,
			};
		},
		5000,
	],
	[
		"a new firing starts",
		(kiln) => {
			kiln.state = { ...heating, temperature: 550 };
		},
		5000,
	],
])("withdraws the estimate once %s", async (_, change, wait) => {
	const kiln = coolingKiln(cooled(8));
	await pass();
	expect(estimatedAt()).toBeDefined();
	change(kiln);
	await pass(wait);
	expect(screen.queryByText(ESTIMATE)).toBeNull();
});

test("only the kiln's reading decides when it's ready to open", async () => {
	// The record says it's still 60 °C, and minutes away.
	const kiln = coolingKiln([81, 78, 75, 72, 69, 66, 63, 60], {
		state: {
			...lastCooling,
			opening: { ...lastCooling.opening, phase: "ready" },
			temperature: 49,
		},
	});
	await pass();
	expect(screen.getByText("Ready to open")).toBeDefined();
	expect(screen.queryByText(ESTIMATE)).toBeNull();
	kiln.state = { ...lastCooling, temperature: 560 };
	await pass(5000);
	const at = Date.parse(estimatedAt() ?? "");
	// Past the estimated time, and still too hot.
	await pass(at - Date.now() + 60_000);
	expect(screen.getByText(KEEP_CLOSED)).toBeDefined();
	expect(screen.queryByText("Ready to open")).toBeNull();
});

test("readings too extreme for an estimate leave the page and Stop working", async () => {
	const kiln = coolingKiln([1e12, 1e12, 1e12, 1e12, 1e12 - 1]);
	await pass();
	// The record was read and used.
	expect(screen.getByText("Cooling at 6 °C/h")).toBeDefined();
	expect(screen.getByText(KEEP_CLOSED)).toBeDefined();
	expect(screen.queryByText(ESTIMATE)).toBeNull();
	kiln.state = { ...heating, temperature: 550 };
	await pass(5000);
	expect(
		screen.getByRole("button", { name: "Stop firing" }).matches(":disabled")
	).toBe(false);
});

test("doesn't estimate without the firing's start time", async () => {
	coolingKiln(cooled(8), {
		startedAt: 0,
		state: {
			...lastCooling,
			last_firing: { ...lastCooling.last_firing, ended_at: 0 },
		},
	});
	await pass();
	expect(measuredReading()).toContain("579 °C");
	expect(screen.getByText(KEEP_CLOSED)).toBeDefined();
	expect(screen.queryByText(ESTIMATE)).toBeNull();
});

test.each([
	["ends at the threshold", FINISHED],
	// The kiln records nothing after that, but these alone would give a time.
	["has later, hotter samples", [50, ...cooled(8)]],
])("doesn't estimate from a final record that %s", async (_, samples) => {
	coolingKiln(samples, { state: rebounded });
	await pass();
	expect(screen.getByText(UNAVAILABLE)).toBeDefined();
	expect(screen.getByText(KEEP_CLOSED)).toBeDefined();
	expect(screen.queryByText(ESTIMATE)).toBeNull();
});
