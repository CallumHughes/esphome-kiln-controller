import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import cooling from "../../../packages/contract/fixtures/state/cooling.json";
import finished from "../../../packages/contract/fixtures/state/finished.json";
import heating from "../../../packages/contract/fixtures/state/heating-ramp.json";
import unsynced from "../../../packages/contract/fixtures/state/heating-ramp-ntp-not-synced.json";
import holding from "../../../packages/contract/fixtures/state/holding.json";
import idle from "../../../packages/contract/fixtures/state/idle.json";
import unavailable from "../../../packages/contract/fixtures/state/idle-sensor-not-ready.json";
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
			<Status />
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

test("marks cached readings as last known until a new request succeeds", async () => {
	const client = renderStatus(
		async () => Response.json(heating),
		new QueryClient()
	);
	expect(await screen.findByText("Connected")).toBeDefined();
	cleanup();
	const { promise, resolve } = Promise.withResolvers<Response>();
	renderStatus(() => promise, client);
	expect(screen.getByText("Reconnecting…")).toBeDefined();
	expect(screen.getByText("312.5")).toBeDefined();
	expect(
		screen.getByText("Showing the last known readings until the kiln responds.")
	).toBeDefined();
	await act(async () => resolve(Response.json(idle)));
	expect(await screen.findByText("Connected")).toBeDefined();
	expect(
		screen.queryByText(
			"Showing the last known readings until the kiln responds."
		)
	).toBeNull();
	client.clear();
});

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
