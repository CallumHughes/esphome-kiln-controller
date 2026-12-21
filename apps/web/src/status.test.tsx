import { stepsHash } from "@esphome-kiln-controller/contract/steps-hash";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, expect, test, vi } from "vitest";
import recordedCooling from "../../../packages/contract/fixtures/firing/cooling.json";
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
import lastCooling from "../../../packages/contract/fixtures/state/last-cooling.json";
import ready from "../../../packages/contract/fixtures/state/last-ready.json";
import fault from "../../../packages/contract/fixtures/state/last-unknown.json";
import { LIVE_READING_LIMIT } from "./lib/kiln-state";
import { Status } from "./status";

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

const noRecord = () => Response.json(firingNone, { status: 404 });

function summary({ name, steps }: typeof recordedRunning.schedule) {
	return { name, steps_hash: stepsHash(steps) };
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
	record: (url: string) => Promise<Response> = planOnly(heating)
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
				<Status />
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
		if (text.startsWith("Measured")) {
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
			.mockResolvedValueOnce(new Response(null, { status: 500 }))
	);
	expect(await screen.findByText("Ready to open")).toBeDefined();
	expect(screen.getByText("601.5 °C")).toBeDefined();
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
const LAST_SAMPLE = /^Measured · .* · 83\.2 °C$/u;

/** The measured lines' path data as drawn: the recorded line, then the live. */
function measuredPaths() {
	return [
		...screen
			.getByRole("slider")
			.querySelectorAll('path[stroke="var(--color-measured)"]'),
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

// /kiln/state for the firing in the cooling record fixture, which ran 545 s.
const recordedLast = {
	...lastCooling,
	last_firing: {
		...lastCooling.last_firing,
		id: recordedCooling.id,
		schedule: summary(recordedCooling.schedule),
		started_at: recordedCooling.started_at,
		ended_at: recordedCooling.started_at + 545,
	},
};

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

test("draws the last firing's plan, record and cooling, then live readings", async () => {
	const { started_at } = recordedCooling;
	vi.useFakeTimers({ now: (started_at + 1200) * 1000 });
	let state = { ...recordedLast, temperature: 81.4 };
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
		...recordedLast,
		last_firing: { ...recordedLast.last_firing, started_at: 0, ended_at: 0 },
	};
	renderStatus(
		async () => Response.json(untimed),
		undefined,
		async () => Response.json({ ...recordedCooling, started_at: 0 })
	);
	expect(await screen.findByText("Elapsed time")).toBeDefined();
	expect(measuredReading()).toMatch(LAST_SAMPLE);
	expect(measuredReading()).toContain("19m");
});

test.each([
	["no record", {}, async () => noRecord()],
	[
		"another firing's record",
		{},
		async () => Response.json({ ...recordedCooling, started_at: 1 }),
	],
	[
		"a plan out of range",
		{},
		async () =>
			Response.json({
				...recordedCooling,
				schedule: { name: "Drying", steps: [[0, 100, 1]] },
			}),
	],
])("leaves the last firing's card alone with %s", async (_, odd, record) => {
	vi.useFakeTimers();
	renderStatus(
		async () =>
			Response.json({
				...recordedLast,
				last_firing: { ...recordedLast.last_firing, ...odd },
			}),
		undefined,
		record
	);
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(screen.getByText("Last firing")).toBeDefined();
	expect(screen.queryByRole("list", { name: "Schedule steps" })).toBeNull();
	expect(screen.getByText("Schedule steps unavailable.")).toBeDefined();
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
	kiln.state = recordedLast;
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
				...recordedLast,
				temperature: null,
				opening: { ...lastCooling.opening, phase: "unknown", valid_for_ms: 0 },
			}),
		undefined,
		async () => Response.json(recordedCooling)
	);
	await screen.findByText("Measured");
	expect(measuredPaths().map(stretches)).toEqual([[14, 1]]);
});

test("ends the cooling line at the first reading ready to open", async () => {
	const { started_at } = recordedCooling;
	vi.useFakeTimers({ now: (started_at + 1200) * 1000 });
	const kiln = { state: { ...recordedLast, temperature: 50.1 } };
	renderStatus(
		async () => Response.json(kiln.state),
		undefined,
		async () => Response.json(recordedCooling)
	);
	await act(() => vi.advanceTimersByTimeAsync(100));
	const opening = { ...recordedLast.opening, phase: "ready" };
	kiln.state = { ...recordedLast, opening, temperature: 49.9 };
	await act(() => vi.advanceTimersByTimeAsync(5000));
	expect(measuredReading()).toContain("49.9 °C");
	kiln.state = { ...recordedLast, opening, temperature: 30 };
	await act(() => vi.advanceTimersByTimeAsync(300_000));
	expect(measuredReading()).toContain("49.9 °C");
});

test("adds nothing to a cooling the kiln recorded to the end", async () => {
	const { started_at } = recordedCooling;
	vi.useFakeTimers({ now: (started_at + 40_000) * 1000 });
	renderStatus(
		async () =>
			Response.json({
				...recordedLast,
				opening: { ...recordedLast.opening, phase: "ready" },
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

test("reads again when an untimed last firing is replaced by one with its id", async () => {
	const untimed = (name: string, sample: number) => {
		const firing = {
			id: 1,
			schedule: { ...recordedCooling.schedule, name },
			started_at: 0,
		};
		return {
			record: {
				...recordedCooling,
				...firing,
				cooling: { ...recordedCooling.cooling, samples: [sample] },
			},
			state: {
				...recordedLast,
				last_firing: {
					...recordedLast.last_firing,
					...firing,
					schedule: summary(firing.schedule),
					ended_at: 0,
				},
			},
		};
	};
	vi.useFakeTimers();
	const kiln = { now: untimed("First", 99) };
	renderStatus(
		async () => Response.json(kiln.now.state),
		undefined,
		async () => Response.json(kiln.now.record)
	);
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(measuredReading()).toContain("99 °C");
	kiln.now = untimed("Second", 60);
	await act(() => vi.advanceTimersByTimeAsync(5100));
	expect(screen.getByText("Second")).toBeDefined();
	expect(measuredReading()).toContain("60 °C");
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

test("an untimed firing's end keeps its steps but draws only the record read after it", async () => {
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
		...recordedLast,
		last_firing: { ...recordedLast.last_firing, started_at: 0, ended_at: 0 },
	};
	await act(() => vi.advanceTimersByTimeAsync(5000));
	expect(screen.getByText("Last firing")).toBeDefined();
	expect(record).toHaveBeenCalledTimes(2);
	expect(screen.getByRole("list", { name: "Schedule steps" })).toBeDefined();
	expect(screen.queryByRole("slider")).toBeNull();
	ended.resolve(Response.json({ ...recordedCooling, started_at: 0 }));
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
	const opening = { ...recordedLast.opening, phase: "ready" };
	const kiln = { state: { ...recordedLast, opening, temperature: 49.9 } };
	renderStatus(
		async () => Response.json(kiln.state),
		undefined,
		() => pending.promise
	);
	await act(() => vi.advanceTimersByTimeAsync(100));
	kiln.state = { ...kiln.state, temperature: 49.8 };
	await act(() => vi.advanceTimersByTimeAsync(5000));
	expect(screen.getByText("49.8")).toBeDefined();
	expect(screen.getByText("Loading schedule steps…")).toBeDefined();
	pending.resolve(Response.json(recordedCooling));
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(measuredReading()).toContain("49.9 °C");
});

test("starts the cooling line again when the same firing ends again", async () => {
	const { started_at } = recordedCooling;
	vi.useFakeTimers({ now: (started_at + 1200) * 1000 });
	const opening = { ...recordedLast.opening, phase: "ready" };
	const kiln = { state: { ...recordedLast, opening, temperature: 49.9 } };
	renderStatus(
		async () => Response.json(kiln.state),
		undefined,
		async () => Response.json(recordedCooling)
	);
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(measuredReading()).toContain("49.9 °C");
	const { last_firing } = recordedLast;
	kiln.state = {
		...kiln.state,
		last_firing: { ...last_firing, ended_at: last_firing.ended_at + 60 },
		temperature: 49.5,
	};
	await act(() => vi.advanceTimersByTimeAsync(5100));
	expect(measuredReading()).toContain("49.5 °C");
});

test.each([
	["a running firing", "loads", heating, recordedRunning],
	["a running firing", "fails", heating, undefined],
	["the last firing", "loads", recordedLast, recordedCooling],
	["the last firing", "fails", recordedLast, undefined],
])(
	"retrying the steps of %s focuses the page heading when it %s",
	async (_, __, state, record) => {
		vi.useFakeTimers();
		const answer = Promise.withResolvers<Response>();
		const read = vi
			.fn()
			.mockResolvedValueOnce(noRecord())
			.mockReturnValueOnce(answer.promise);
		renderStatus(async () => Response.json(state), undefined, read);
		await act(() => vi.advanceTimersByTimeAsync(100));
		const retry = screen.getByRole("button", { name: "Retry loading steps" });
		retry.focus();
		fireEvent.click(retry);
		const heading = screen.getByRole("heading", { name: "Status" });
		await act(() => vi.advanceTimersByTimeAsync(100));
		expect(screen.getByText("Loading schedule steps…")).toBeDefined();
		expect(document.activeElement).toBe(heading);
		answer.resolve(record ? Response.json(record) : noRecord());
		await act(() => vi.advanceTimersByTimeAsync(100));
		expect(read).toHaveBeenCalledTimes(2);
		expect(
			record
				? screen.getByRole("list", { name: "Schedule steps" })
				: screen.getByRole("button", { name: "Retry loading steps" })
		).toBeDefined();
		expect(document.activeElement).toBe(heading);
	}
);
