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
import cooling from "../../../packages/contract/fixtures/state/cooling.json";
import finished from "../../../packages/contract/fixtures/state/finished.json";
import heating from "../../../packages/contract/fixtures/state/heating-ramp.json";
import unsynced from "../../../packages/contract/fixtures/state/heating-ramp-ntp-not-synced.json";
import holding from "../../../packages/contract/fixtures/state/holding.json";
import idle from "../../../packages/contract/fixtures/state/idle.json";
import unavailable from "../../../packages/contract/fixtures/state/idle-sensor-not-ready.json";
import ready from "../../../packages/contract/fixtures/state/last-ready.json";
import fault from "../../../packages/contract/fixtures/state/last-unknown.json";
import { LIVE_READING_LIMIT } from "./lib/kiln-state";
import { Status } from "./status";

afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

function renderStatus(
	fetchMock: typeof fetch,
	client = new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } })
) {
	vi.stubGlobal("fetch", fetchMock);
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
	renderStatus(async () => Response.json(state));
	expect(await screen.findByText(label)).toBeDefined();
});

test("keeps the last reading across unchanged and failed requests, then recovers", async () => {
	const read = vi
		.fn<typeof fetch>()
		.mockResolvedValueOnce(Response.json(heating, { headers: { ETag: '"1"' } }))
		.mockResolvedValueOnce(new Response(null, { status: 304 }))
		.mockResolvedValueOnce(new Response(null, { status: 500 }))
		.mockResolvedValueOnce(Response.json({}))
		.mockResolvedValueOnce(Response.json(idle));
	const client = renderStatus(read);
	expect(screen.getByText("Connecting…")).toBeDefined();
	expect(await screen.findByText("Step 1 of 3")).toBeDefined();
	expect(screen.getByText("312.5")).toBeDefined();
	expect(screen.getByText("318.8")).toBeDefined();
	await act(() => client.refetchQueries());
	expect(read).toHaveBeenLastCalledWith(
		"/kiln/state",
		expect.objectContaining({ headers: { "If-None-Match": '"1"' } })
	);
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
		await act(() => vi.advanceTimersByTimeAsync(0));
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
	renderStatus(async () => Response.json(unsynced));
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

test("advances through the estimate on a 304 and clears overtime on completion", async () => {
	const eta = (cooling.started_at + 45_555) * 1000;
	vi.useFakeTimers({ now: eta - 5000 });
	const read = vi
		.fn<typeof fetch>()
		// In the final hold, so no ramp is left to push the finish back.
		.mockResolvedValueOnce(
			Response.json(
				{ ...cooling, target_temperature: 700 },
				{ headers: { ETag: '"1"' } }
			)
		)
		.mockResolvedValueOnce(new Response(null, { status: 304 }))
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
	renderStatus(async () =>
		Response.json({
			...heating,
			schedule: { name: "Same", steps: [[80, 21, 0]] },
		})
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

test.each([
	{ step: 4 },
	{ started_at: -1 },
	{ start_temperature: null },
	{ schedule: { name: "Bad ramp", steps: [[0, 600, 0]] } },
	{ schedule: { name: "Long hold", steps: [[80, 600, 50_000]] } },
])("keeps live readings when firing data is out of range %j", async (odd) => {
	renderStatus(async () => Response.json({ ...heating, ...odd }));
	expect(await screen.findByText("Connected")).toBeDefined();
	expect(screen.getByText("312.5")).toBeDefined();
	expect(
		screen.getByText("can't draw the plan", { exact: false })
	).toBeDefined();
	expect(screen.queryByRole("slider")).toBeNull();
});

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
	renderStatus(read, client);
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
	client.clear();
});

test.each([
	["the kiln clock is not synced", unsynced],
	["the sensor is not ready", { ...heating, temperature: null }],
] as const)("omits the measured trace when %s", async (_, state) => {
	vi.useFakeTimers({ now: heating.started_at * 1000 + 60_000 });
	renderStatus(async () => Response.json(state));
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
			.mockResolvedValueOnce(new Response(null, { status: 304 }))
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
