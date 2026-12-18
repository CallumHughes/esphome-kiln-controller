import cooling from "@esphome-kiln-controller/contract/fixtures/state/cooling.json";
import finished from "@esphome-kiln-controller/contract/fixtures/state/finished.json";
import ramp from "@esphome-kiln-controller/contract/fixtures/state/heating-ramp.json";
import unsynced from "@esphome-kiln-controller/contract/fixtures/state/heating-ramp-ntp-not-synced.json";
import holding from "@esphome-kiln-controller/contract/fixtures/state/holding.json";
import idle from "@esphome-kiln-controller/contract/fixtures/state/idle.json";
import { render, screen } from "@testing-library/svelte";
import { get } from "svelte/store";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import App from "./kiln-app.svelte";
import type { KilnState } from "./lib/stores";
import { connection_status, current_state } from "./lib/stores";
import Plot from "./lib/u-plot.svelte";

// Use the real status route and plot calculations. Only the canvas component
// is replaced so we can inspect the data and marker supplied to it.
vi.mock("./lib/u-plot.svelte", () => ({ default: vi.fn() }));

const fetchState = vi.fn<typeof fetch>();

beforeEach(() => {
	vi.useFakeTimers();
	vi.mocked(Plot).mockClear();
	vi.stubGlobal("EventSource", EventTarget);
	vi.stubGlobal("matchMedia", () => ({ matches: false }));
	vi.stubGlobal("fetch", fetchState.mockReset());
	current_state.set({} as KilnState);
	connection_status.set({ status: "pending", lastStatusCode: null });
});

afterEach(() => {
	vi.useRealTimers();
});

test("shows connection progress, keeps the last state on 304, and reports HTTP errors", async () => {
	const first = Promise.withResolvers<Response>();
	fetchState
		.mockReturnValueOnce(first.promise)
		.mockResolvedValueOnce(new Response(null, { status: 304 }))
		.mockResolvedValueOnce(new Response(null, { status: 503 }));
	render(App);
	await vi.advanceTimersByTimeAsync(0);
	expect(screen.getByText("Connecting...")).toBeTruthy();
	expect(fetchState).toHaveBeenCalledWith(
		"/kiln/state",
		expect.objectContaining({ headers: {}, cache: "no-store" })
	);

	first.resolve(Response.json(idle, { headers: { ETag: '"a"' } }));
	await vi.advanceTimersByTimeAsync(0);
	expect(screen.getByText("No schedule running")).toBeTruthy();
	expect(get(connection_status)).toEqual({
		status: "connected",
		lastStatusCode: 200,
	});

	await vi.advanceTimersByTimeAsync(5000);
	expect(fetchState.mock.calls[1][1]?.headers).toEqual({
		"If-None-Match": '"a"',
	});
	expect(get(current_state)).toEqual(idle);
	expect(get(connection_status)).toEqual({
		status: "connected",
		lastStatusCode: 304,
	});

	await vi.advanceTimersByTimeAsync(5000);
	expect(screen.getByText("Connection error")).toBeTruthy();
	expect(get(connection_status)).toEqual({
		status: "error",
		lastStatusCode: 503,
	});
});

test("drops a stale ETag when a 304 arrives without any cached data", async () => {
	fetchState
		.mockResolvedValueOnce(
			Response.json(idle, { headers: { ETag: '"stale"' } })
		)
		.mockResolvedValueOnce(new Response(null, { status: 304 }))
		.mockResolvedValueOnce(Response.json(idle));
	render(App);
	await vi.advanceTimersByTimeAsync(0);
	current_state.set({} as KilnState);
	await vi.advanceTimersByTimeAsync(5000);
	expect(fetchState.mock.calls[1][1]?.headers).toEqual({
		"If-None-Match": '"stale"',
	});
	await vi.advanceTimersByTimeAsync(5000);
	expect(fetchState.mock.calls[2][1]?.headers).toEqual({});
	expect(screen.getByText("No schedule running")).toBeTruthy();
});

test("aborts a stalled request at ten seconds and retries five seconds later", async () => {
	fetchState
		.mockImplementationOnce(
			(_url, init) =>
				new Promise((_resolve, reject) => {
					init?.signal?.addEventListener("abort", () =>
						reject(init.signal?.reason)
					);
				})
		)
		.mockResolvedValueOnce(Response.json(idle));
	render(App);
	await vi.advanceTimersByTimeAsync(9999);
	const signal = fetchState.mock.calls[0][1]?.signal;
	expect(signal?.aborted).toBe(false);
	expect(screen.getByText("Connecting...")).toBeTruthy();
	await vi.advanceTimersByTimeAsync(1);
	expect(signal?.aborted).toBe(true);
	expect(get(connection_status)).toEqual({
		status: "error",
		lastStatusCode: null,
	});
	expect(
		screen.getByText("Could not reach the kiln", { exact: false })
	).toBeTruthy();
	await vi.advanceTimersByTimeAsync(4999);
	expect(fetchState).toHaveBeenCalledTimes(1);
	await vi.advanceTimersByTimeAsync(1);
	expect(screen.getByText("No schedule running")).toBeTruthy();
});

test.each([
	{ phase: "ramp", state: ramp, elapsed: 13_399, step: 0, target: 318.75 },
	{ phase: "hold", state: holding, elapsed: 36_000, step: 1, target: 1000 },
	{ phase: "cooling", state: cooling, elapsed: 40_275, step: 2, target: 845 },
	{ phase: "finished", state: finished, elapsed: 45_555, step: 3, target: 700 },
])(
	"shows progress, ETA and setpoint marker during $phase",
	async ({ state, elapsed, step, target }) => {
		const now = state.started_at + elapsed;
		vi.setSystemTime(now * 1000);
		fetchState.mockResolvedValueOnce(Response.json(state));
		render(App);
		await vi.advanceTimersByTimeAsync(0);
		expect(screen.getByText("bisque")).toBeTruthy();

		const activeRows = screen
			.getAllByRole("row")
			.filter((row) => row.classList.contains("table-active"));
		const done = state === finished;
		const progress = done ? "Finished" : `${step} of 3 steps completed`;
		expect(screen.getByText(progress)).toBeTruthy();
		expect(
			activeRows.map((row) => row.querySelector("th")?.textContent)
		).toEqual(done ? [] : [String(step)]);
		expect(screen.queryByRole("time")?.getAttribute("datetime")).toBe(
			done ? undefined : "2026-12-19T01:59:15.000Z"
		);

		const chart = vi.mocked(Plot).mock.lastCall?.[1];
		// Both ends of each hold are plotted, even the zero-minute first hold.
		expect(chart?.data).toEqual([
			[0, 26_055, 26_055, 35_655, 36_555, 43_755, 45_555].map(
				(offset) => state.started_at + offset
			),
			[21, 600, 600, 1000, 1000, 700, 700],
		]);
		expect(chart?.progressMarker).toEqual({
			x: now,
			y: target,
			active: !done,
		});
	}
);

test("replaces a past ETA while the kiln is still running, even with cached state", async () => {
	const eta = (cooling.started_at + 45_555) * 1000;
	vi.setSystemTime(eta - 2000);
	fetchState
		.mockResolvedValueOnce(
			Response.json(cooling, { headers: { ETag: '"cooling"' } })
		)
		.mockResolvedValueOnce(new Response(null, { status: 304 }))
		.mockResolvedValueOnce(Response.json(finished));
	render(App);
	await vi.advanceTimersByTimeAsync(0);
	expect(screen.getByRole("time").getAttribute("datetime")).toBe(
		new Date(eta).toISOString()
	);

	await vi.advanceTimersByTimeAsync(5000);
	expect(screen.queryByRole("time")).toBeNull();
	expect(
		screen.getByText("Firing is taking longer than estimated.")
	).toBeTruthy();
	expect(screen.getByText("2 of 3 steps completed")).toBeTruthy();
	expect(vi.mocked(Plot).mock.lastCall?.[1].progressMarker?.active).toBe(true);

	await vi.advanceTimersByTimeAsync(5000);
	expect(screen.getByText("Finished")).toBeTruthy();
	expect(
		screen.queryByText("Firing is taking longer than estimated.")
	).toBeNull();
});

test("keeps step progress but omits chart and ETA without a synced start time", async () => {
	fetchState.mockResolvedValueOnce(Response.json(unsynced));
	render(App);
	await vi.advanceTimersByTimeAsync(0);
	expect(screen.getByText("0 of 3 steps completed")).toBeTruthy();
	expect(screen.getByText("NTP had not synced", { exact: false })).toBeTruthy();
	expect(screen.queryByRole("time")).toBeNull();
	expect(Plot).not.toHaveBeenCalled();
});
