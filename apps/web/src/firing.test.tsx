import type { ScheduleStep } from "@esphome-kiln-controller/contract";
import { ERROR_REASONS } from "@esphome-kiln-controller/contract";
import {
	act,
	cleanup,
	fireEvent,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import heating from "../../../packages/contract/fixtures/state/heating-ramp.json";
import idle from "../../../packages/contract/fixtures/state/idle.json";
import recovery from "../../../packages/contract/fixtures/state/recovery-eligible-hold.json";
import { kilnStateKey } from "./lib/kiln-state";
import type { FakeKiln } from "./test-kiln";
import { error, fakeKiln, renderApp } from "./test-kiln";

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

const bisque: { name: string; schedule: ScheduleStep[] } = {
	name: "Bisque",
	schedule: [
		[100, 600, 0],
		[150, 950, 15],
	],
};

const UNCONFIRMED_START = /Could not confirm whether the firing started/u;
const UNCONFIRMED_STOP = /Could not confirm the kiln stopped/u;
const NO_READING = /no temperature reading/u;
const PLAN = /fires from about 20 °C through 2 steps/u;
const UNSAVED = /Save or discard your changes/u;
const ELSEWHERE = /Another firing started before this one/u;
const HEATING_NAME = heating.schedule.name;
const RECONNECTING_NOTE =
	/Waiting for the kiln to respond\. Stop stays available/u;
const DISCONNECTED_NOTE = /a stop request may not reach it/u;

const starts = (kiln: FakeKiln) =>
	kiln.requests.filter((request) => request === "POST /kiln/schedule");
const cancels = (kiln: FakeKiln) =>
	kiln.requests.filter((request) => request === "POST /kiln/schedule/cancel");

const dialog = () => screen.getByRole("alertdialog");
const dialogButton = (name: string) =>
	within(dialog()).getByRole("button", { name }) as HTMLButtonElement;

async function openStart() {
	renderApp("/schedules/1-1");
	await screen.findByRole("heading", { name: "Bisque", level: 1 });
	fireEvent.click(screen.getByRole("button", { name: "Start firing" }));
	await screen.findByRole("alertdialog");
}

test("starts the saved schedule after confirmation and shows it on Status", async () => {
	const kiln = fakeKiln([bisque]);
	await openStart();
	expect(await within(dialog()).findByText(PLAN)).toBeDefined();
	fireEvent.click(dialogButton("Start firing"));
	const heading = await screen.findByRole("heading", {
		name: "Status",
		level: 1,
	});
	// The schedule page is gone, so focus moves to the page it opened.
	await waitFor(() => expect(document.activeElement).toBe(heading));
	expect(kiln.firing).toEqual(bisque);
	expect(starts(kiln)).toHaveLength(1);
	expect(await screen.findByText("Bisque")).toBeDefined();
	expect(screen.getByText("Step 1 of 2")).toBeDefined();
});

test("an acknowledged start leaves Stop available even if every subsequent poll fails", async () => {
	const kiln = fakeKiln([bisque]);
	await openStart();
	await within(dialog()).findByText(PLAN);
	kiln.beforeStart = () => {
		kiln.down = true;
	};
	fireEvent.click(dialogButton("Start firing"));
	// The cached reading predates the start, so it can't hide Stop.
	expect(
		await screen.findByRole("button", {
			name: "Stop firing",
			description: RECONNECTING_NOTE,
		})
	).toBeDefined();
	await screen.findByText("Disconnected");
	expect(kiln.firing).toEqual(bisque);
	expect(screen.queryByText("No schedule running")).toBeNull();
	expect(screen.getByText("Firing status unknown")).toBeDefined();
	fireEvent.click(
		screen.getByRole("button", {
			name: "Stop firing",
			description: DISCONNECTED_NOTE,
		})
	);
	await screen.findByRole("alertdialog");
	kiln.down = false;
	fireEvent.click(dialogButton("Stop firing"));
	await screen.findByText("No schedule running");
	expect(cancels(kiln)).toHaveLength(1);
	expect(kiln.firing).toBeNull();
});

// Bisque from 20 °C takes 8h 23m (30,180 s).
const BISQUE_SECONDS = 30_180;

// The clock runs on from `now`, so the reading lands a moment later.
const finishAt = () =>
	new Date(within(dialog()).getByRole("time").getAttribute("datetime") ?? "");

async function finishFrom(now: Date) {
	vi.useFakeTimers({ now, shouldAdvanceTime: true });
	fakeKiln([bisque]);
	await openStart();
	await within(dialog()).findByText(PLAN);
	const expected = new Date(now.getTime() + BISQUE_SECONDS * 1000);
	return {
		expected,
		lag: finishAt().getTime() - expected.getTime(),
		text: within(dialog()).getByRole("time").textContent,
	};
}

test("shows the estimated finish as a time on the same day", async () => {
	const { expected, lag, text } = await finishFrom(new Date(2026, 11, 20, 9));
	expect(lag).toBeGreaterThanOrEqual(0);
	expect(lag).toBeLessThan(1000);
	expect(text).toBe(
		expected.toLocaleTimeString(undefined, {
			hour: "2-digit",
			minute: "2-digit",
		})
	);
});

test("dates an estimated finish past midnight and moves it on with each reading", async () => {
	const { expected, lag, text } = await finishFrom(new Date(2026, 11, 20, 20));
	expect(lag).toBeGreaterThanOrEqual(0);
	expect(lag).toBeLessThan(1000);
	expect(text).toBe(
		expected.toLocaleString(undefined, {
			day: "numeric",
			month: "short",
			hour: "2-digit",
			minute: "2-digit",
		})
	);
	await act(() => vi.advanceTimersByTimeAsync(60_000));
	expect(finishAt().getTime()).toBeGreaterThanOrEqual(
		expected.getTime() + 55_000
	);
});

test("never shows the seconds-old idle reading from before a start as live", async () => {
	const kiln = fakeKiln([bisque]);
	await openStart();
	await within(dialog()).findByText(PLAN);
	const { promise, resolve } = Promise.withResolvers<void>();
	kiln.beforeStart = () => {
		const answer = kiln.fetch.getMockImplementation();
		vi.stubGlobal("fetch", async (...request: Parameters<typeof fetch>) => {
			if (String(request[0]) === "/kiln/state") {
				await promise;
			}
			return answer?.(...request) as Promise<Response>;
		});
	};
	fireEvent.click(dialogButton("Start firing"));
	await screen.findByRole("heading", { name: "Status", level: 1 });
	expect(screen.getByText("Reconnecting…")).toBeDefined();
	expect(screen.queryByText("No schedule running")).toBeNull();
	expect(screen.getByText("Firing status unknown")).toBeDefined();
	resolve();
	expect(await screen.findByText("Step 1 of 2")).toBeDefined();
	expect(screen.getByText("Connected")).toBeDefined();
});

test("dismissing the dialog sends nothing", async () => {
	const kiln = fakeKiln([bisque]);
	await openStart();
	await waitFor(() =>
		expect(dialogButton("Start firing").disabled).toBe(false)
	);
	fireEvent.click(dialogButton("Don't start"));
	await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
	expect(starts(kiln)).toEqual([]);
	expect(kiln.firing).toBeNull();
});

test("waits for a fresh reading before offering to start", async () => {
	const kiln = fakeKiln([bisque]);
	renderApp("/schedules/1-1");
	await screen.findByRole("heading", { name: "Bisque", level: 1 });
	const reading = Promise.withResolvers<Response>();
	kiln.fetch.mockReturnValueOnce(reading.promise);
	fireEvent.click(screen.getByRole("button", { name: "Start firing" }));
	expect(await within(dialog()).findByText("Checking the kiln…")).toBeDefined();
	expect(dialogButton("Start firing").disabled).toBe(true);
	reading.resolve(
		Response.json({
			...heating,
			running: false,
			step: 0,
			schedule: { name: "", steps: [] },
		})
	);
	await waitFor(() =>
		expect(dialogButton("Start firing").disabled).toBe(false)
	);
});

test("a poll started before opening the dialog cannot enable Start", async () => {
	const kiln = fakeKiln([bisque]);
	const { client } = renderApp("/schedules/1-1");
	await screen.findByRole("heading", { name: "Bisque", level: 1 });
	const earlier = Promise.withResolvers<typeof idle>();
	const fresh = Promise.withResolvers<Response>();
	// The editor currently sits outside the polling shell. Simulate another
	// consumer already fetching the shared state when Start is pressed.
	const poll = client.prefetchQuery({
		queryKey: kilnStateKey,
		queryFn: async () => ({ state: await earlier.promise, etag: null }),
	});
	const read = vi.fn(() => fresh.promise);
	kiln.fetch.mockImplementationOnce(read);
	fireEvent.click(screen.getByRole("button", { name: "Start firing" }));
	await screen.findByRole("alertdialog");
	earlier.resolve(idle);
	await act(() => poll);
	expect(read).toHaveBeenCalledOnce();
	expect(dialogButton("Start firing").disabled).toBe(true);

	fresh.resolve(Response.json(heating));
	expect(
		await within(dialog()).findByRole("button", { name: "Stop firing" })
	).toBeDefined();
});

test("a running firing must be stopped, then the start confirmed separately", async () => {
	const kiln = fakeKiln([bisque]);
	kiln.running = true;
	await openStart();
	expect(
		await within(dialog()).findByText(
			new RegExp(`“${HEATING_NAME}” is firing \\(step 1 of 3\\)`, "u")
		)
	).toBeDefined();
	expect(
		within(dialog()).queryByRole("button", { name: "Start firing" })
	).toBeNull();

	// Keeping the firing changes nothing.
	fireEvent.click(dialogButton("Keep firing"));
	await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
	expect(kiln.running).toBe(true);

	fireEvent.click(screen.getByRole("button", { name: "Start firing" }));
	fireEvent.click(
		await within(await screen.findByRole("alertdialog")).findByRole("button", {
			name: "Stop firing",
		})
	);
	await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
	expect(kiln.running).toBe(false);
	expect(cancels(kiln)).toHaveLength(1);
	// Stopping never starts the new schedule by itself.
	expect(starts(kiln)).toEqual([]);

	fireEvent.click(screen.getByRole("button", { name: "Start firing" }));
	await screen.findByRole("alertdialog", { name: "Start “Bisque”?" });
	await waitFor(() =>
		expect(dialogButton("Start firing").disabled).toBe(false)
	);
	fireEvent.click(dialogButton("Start firing"));
	await screen.findByRole("heading", { name: "Status", level: 1 });
	expect(kiln.firing).toEqual(bisque);
});

test("a firing started elsewhere first is shown and nothing is retried", async () => {
	const kiln = fakeKiln([bisque]);
	await openStart();
	await waitFor(() =>
		expect(dialogButton("Start firing").disabled).toBe(false)
	);
	kiln.beforeStart = () => {
		kiln.running = true;
	};
	fireEvent.click(dialogButton("Start firing"));
	expect(await within(dialog()).findByText(ELSEWHERE)).toBeDefined();
	expect(
		within(dialog()).getByRole("heading", { name: "The firing has changed" })
	).toBeDefined();
	expect(
		within(dialog()).queryByRole("button", { name: "Stop firing" })
	).toBeNull();
	expect(starts(kiln)).toHaveLength(1);
	expect(kiln.running).toBe(true);
	expect(kiln.firing).toBeNull();
});

test.each([
	[
		"timeout",
		() => Promise.reject(new DOMException("timed out", "TimeoutError")),
	],
	["HTML fallback", () => Promise.resolve(new Response("<html></html>"))],
	["empty body", () => Promise.resolve(new Response(null, { status: 204 }))],
	["wrong status", () => Promise.resolve(Response.json({ status: "error" }))],
	[
		"extra fields",
		() =>
			Promise.resolve(Response.json({ status: "ok", reason: "unexpected" })),
	],
] as const)(
	"an unconfirmed start (%s) reports the uncertainty and isn't resent",
	async (_, answer) => {
		const kiln = fakeKiln([bisque]);
		await openStart();
		await waitFor(() =>
			expect(dialogButton("Start firing").disabled).toBe(false)
		);
		kiln.fetch.mockImplementationOnce(answer);
		fireEvent.click(dialogButton("Start firing"));
		expect(await within(dialog()).findByText(UNCONFIRMED_START)).toBeDefined();
		// The mocked answer isn't logged in kiln.requests, so count the calls.
		const posts = kiln.fetch.mock.calls.filter(
			([url, init]) =>
				String(url) === "/kiln/schedule" && init?.method === "POST"
		);
		expect(posts).toHaveLength(1);
		expect(
			screen.queryByRole("heading", { name: "Status", level: 1 })
		).toBeNull();
	}
);

test("offline: the dialog says the kiln is unreachable and can't start", async () => {
	const kiln = fakeKiln([bisque]);
	renderApp("/schedules/1-1");
	await screen.findByRole("heading", { name: "Bisque", level: 1 });
	kiln.down = true;
	fireEvent.click(screen.getByRole("button", { name: "Start firing" }));
	expect(
		await within(await screen.findByRole("alertdialog")).findByText(
			"Could not reach the kiln."
		)
	).toBeDefined();
	expect(dialogButton("Start firing").disabled).toBe(true);
	expect(starts(kiln)).toEqual([]);
});

test("a sensor with no reading can't start a firing", async () => {
	const kiln = fakeKiln([bisque]);
	kiln.temperature = null;
	await openStart();
	expect(await within(dialog()).findByText(NO_READING)).toBeDefined();
	expect(dialogButton("Start firing").disabled).toBe(true);
	expect(starts(kiln)).toEqual([]);
});

test("unsaved edits must be saved or discarded before starting", async () => {
	fakeKiln([bisque]);
	renderApp("/schedules/1-1");
	await screen.findByRole("heading", { name: "Bisque", level: 1 });
	fireEvent.change(screen.getByLabelText("Step 1 Target (°C)"), {
		target: { value: "700" },
	});
	const start = screen.getByRole("button", {
		name: "Start firing",
	}) as HTMLButtonElement;
	expect(start.disabled).toBe(true);
	expect(screen.getByText(UNSAVED)).toBeDefined();
});

test("Status stops a firing only after confirmation", async () => {
	const kiln = fakeKiln();
	kiln.running = true;
	renderApp("/status");
	await screen.findByText("Step 1 of 3");
	fireEvent.click(await screen.findByRole("button", { name: "Stop firing" }));
	expect(
		await within(dialog()).findByRole("heading", {
			name: `Stop “${HEATING_NAME}”?`,
		})
	).toBeDefined();
	fireEvent.click(dialogButton("Keep firing"));
	await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
	expect(cancels(kiln)).toEqual([]);

	fireEvent.click(screen.getByRole("button", { name: "Stop firing" }));
	fireEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Stop firing",
		})
	);
	expect(await screen.findByText("No schedule running")).toBeDefined();
	await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
	expect(cancels(kiln)).toHaveLength(1);
	expect(kiln.running).toBe(false);
	// The Stop button has gone, so focus moves to the page heading.
	await waitFor(() =>
		expect(document.activeElement).toBe(
			screen.getByRole("heading", { name: "Status", level: 1 })
		)
	);
});

// Firmware from before firing ids (#55) sends none.
// JSON leaves out the undefined id.
const legacy = { ...heating, id: undefined };
const unsynced = { ...legacy, started_at: 0 };

test.each([
	["ends", heating, idle],
	[
		"is followed by another with the same schedule",
		heating,
		{ ...heating, id: heating.id + 1 },
	],
	[
		"is interrupted",
		heating,
		{
			...idle,
			recovery: { ...recovery.recovery, id: heating.id },
		},
	],
	[
		"restarts with the same schedule, without firing ids",
		legacy,
		{ ...legacy, started_at: legacy.started_at + 1 },
	],
	[
		"changes name, without firing ids",
		legacy,
		{ ...legacy, schedule: { ...legacy.schedule, name: "Glaze" } },
	],
	[
		"changes steps without a synced clock or firing ids",
		unsynced,
		{
			...unsynced,
			schedule: { ...legacy.schedule, steps: bisque.schedule },
		},
	],
	[
		"changes start temperature without a synced clock or firing ids",
		unsynced,
		{ ...unsynced, start_temperature: unsynced.start_temperature + 1 },
	],
] as const)(
	"Status invalidates Stop when the original firing %s",
	async (_, initial, next) => {
		const kiln = fakeKiln();
		kiln.fetch.mockResolvedValueOnce(Response.json(initial));
		const { client } = renderApp("/status");
		await screen.findByText("Step 1 of 3");
		fireEvent.click(screen.getByRole("button", { name: "Stop firing" }));
		await screen.findByRole("alertdialog");
		kiln.fetch.mockResolvedValueOnce(Response.json(next));
		await act(() => client.refetchQueries());
		await screen.findByText("The firing has changed");
		expect(
			within(dialog()).queryByRole("button", { name: "Stop firing" })
		).toBeNull();
		// Even if the original reading returns, the old confirmation is spent.
		kiln.fetch.mockResolvedValueOnce(Response.json(initial));
		await act(() => client.refetchQueries());
		await screen.findByText("Step 1 of 3");
		fireEvent.click(dialogButton("Close"));
		expect(cancels(kiln)).toEqual([]);
	}
);

test("a changed firing invalidates Stop without losing an unconfirmed response", async () => {
	const kiln = fakeKiln();
	kiln.running = true;
	const { client } = renderApp("/status");
	await screen.findByText("Step 1 of 3");
	fireEvent.click(screen.getByRole("button", { name: "Stop firing" }));
	await screen.findByRole("alertdialog");
	const stop = Promise.withResolvers<Response>();
	kiln.fetch.mockReturnValueOnce(stop.promise);
	fireEvent.click(dialogButton("Stop firing"));
	await screen.findByText("Stopping…");
	kiln.running = false;
	await act(() => client.refetchQueries());
	await screen.findByText("The firing has changed");
	expect(dialogButton("Close").disabled).toBe(true);
	stop.resolve(new Response("not JSON"));
	await screen.findByText(UNCONFIRMED_STOP);
	expect(dialogButton("Close").disabled).toBe(false);
	expect(
		within(dialog()).queryByRole("button", { name: "Stop firing" })
	).toBeNull();
});

test("a failed poll leaves Stop available for the same firing", async () => {
	const kiln = fakeKiln();
	kiln.running = true;
	const { client } = renderApp("/status");
	await screen.findByText("Step 1 of 3");
	fireEvent.click(screen.getByRole("button", { name: "Stop firing" }));
	await screen.findByRole("alertdialog");
	kiln.fetch.mockResolvedValueOnce(
		Response.json({ ...heating, step: 1, temperature: 601 })
	);
	await act(() => client.refetchQueries());
	await screen.findByText("Step 2 of 3");
	kiln.down = true;
	await act(() => client.refetchQueries());
	await screen.findByText("Disconnected");
	expect(dialogButton("Stop firing").disabled).toBe(false);
});

test("a fresh visit shows no Stop until the first reading reports a firing", async () => {
	const kiln = fakeKiln();
	kiln.running = true;
	const reading = Promise.withResolvers<Response>();
	kiln.fetch.mockReturnValueOnce(reading.promise);
	renderApp("/status");
	expect(screen.getByText("Connecting…")).toBeDefined();
	expect(screen.getByText("Waiting for the kiln…")).toBeDefined();
	expect(screen.queryByRole("button", { name: "Stop firing" })).toBeNull();
	await act(async () => reading.resolve(Response.json(heating)));
	await screen.findByText("Step 1 of 3");
	// Connected: Stop needs no caveat.
	const stop = screen.getByRole("button", { name: "Stop firing" });
	expect(stop.getAttribute("aria-describedby")).toBeNull();
	expect(screen.queryByText("Waiting for the kiln…")).toBeNull();
});

test("a fresh visit that can't reach the kiln offers Stop with a warning", async () => {
	const kiln = fakeKiln();
	kiln.down = true;
	renderApp("/status");
	await screen.findByText("Disconnected");
	expect(screen.getByText("Firing status unknown")).toBeDefined();
	expect(screen.queryByText("Waiting for the kiln…")).toBeNull();
	fireEvent.click(
		screen.getByRole("button", {
			name: "Stop firing",
			description: DISCONNECTED_NOTE,
		})
	);
	await screen.findByRole("alertdialog");
	fireEvent.click(dialogButton("Stop firing"));
	expect(await within(dialog()).findByText(UNCONFIRMED_STOP)).toBeDefined();
	// Sent once, never retried.
	expect(cancels(kiln)).toHaveLength(1);
});

test("Stop keeps its warning during a retry until the first reading succeeds", async () => {
	const kiln = fakeKiln();
	const retry = Promise.withResolvers<Response>();
	kiln.fetch
		.mockRejectedValueOnce(new Error("Offline"))
		.mockReturnValueOnce(retry.promise);
	const { client } = renderApp("/status");
	await screen.findByText("Disconnected");

	await act(async () => {
		void client.refetchQueries();
		// Flush Query's pending notification while the response is held.
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
	expect(client.isFetching()).toBe(1);
	expect(screen.getByText("Disconnected")).toBeDefined();
	expect(screen.getByText(DISCONNECTED_NOTE)).toBeDefined();
	expect(
		screen.getByRole("button", {
			name: "Stop firing",
			description: DISCONNECTED_NOTE,
		})
	).toBeDefined();

	await act(async () => retry.resolve(Response.json(idle)));
	await screen.findByText("Connected");
	expect(screen.queryByRole("button", { name: "Stop firing" })).toBeNull();
});

test("a running firing keeps Stop, with a warning, while disconnected", async () => {
	const kiln = fakeKiln();
	kiln.running = true;
	const { client } = renderApp("/status");
	await screen.findByText("Step 1 of 3");
	kiln.down = true;
	await act(() => client.refetchQueries());
	await screen.findByText("Disconnected");
	expect(screen.getByText(HEATING_NAME)).toBeDefined();
	expect(
		screen.getByRole("button", {
			name: "Stop firing",
			description: DISCONNECTED_NOTE,
		})
	).toBeDefined();
	kiln.down = false;
	await act(() => client.refetchQueries());
	await screen.findByText("Connected");
	expect(
		screen
			.getByRole("button", { name: "Stop firing" })
			.getAttribute("aria-describedby")
	).toBeNull();
});

test("an idle kiln confirmed since the page opened shows no Stop", async () => {
	fakeKiln();
	renderApp("/status");
	await screen.findByText("No schedule running");
	expect(screen.getByText("Connected")).toBeDefined();
	expect(screen.queryByRole("button", { name: "Stop firing" })).toBeNull();
});

test("Status reports a stop it couldn't confirm", async () => {
	const kiln = fakeKiln();
	kiln.running = true;
	renderApp("/status");
	await screen.findByText("Step 1 of 3");
	fireEvent.click(await screen.findByRole("button", { name: "Stop firing" }));
	await screen.findByRole("alertdialog");
	kiln.down = true;
	fireEvent.click(dialogButton("Stop firing"));
	expect(await within(dialog()).findByText(UNCONFIRMED_STOP)).toBeDefined();
	expect(kiln.running).toBe(true);
});

test("a stop the kiln couldn't record can be retried after the firing ends", async () => {
	const kiln = fakeKiln();
	kiln.running = true;
	kiln.endFailures = 1;
	renderApp("/status");
	await screen.findByText("Step 1 of 3");
	fireEvent.click(screen.getByRole("button", { name: "Stop firing" }));
	await screen.findByRole("alertdialog");
	fireEvent.click(dialogButton("Stop firing"));
	expect(
		await within(dialog()).findByText(
			"The heater is off, but the kiln couldn't record that the firing stopped.",
			{ exact: false }
		)
	).toBeDefined();
	// The reading now says idle, but the cancel still has to be retried.
	await screen.findByText("No schedule running");
	fireEvent.click(dialogButton("Stop firing"));
	await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
	expect(cancels(kiln)).toHaveLength(2);
	expect(kiln.endPending).toBe(false);
});

test("a start refused until the last stop is recorded offers to stop it again", async () => {
	const kiln = fakeKiln([bisque]);
	kiln.endPending = true;
	await openStart();
	await waitFor(() =>
		expect(dialogButton("Start firing").disabled).toBe(false)
	);
	fireEvent.click(dialogButton("Start firing"));
	expect(
		await within(dialog()).findByText(
			"The kiln couldn't record that its last firing stopped, so it won't start another.",
			{ exact: false }
		)
	).toBeDefined();
	fireEvent.click(dialogButton("Stop last firing"));
	await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
	expect(kiln.endPending).toBe(false);
	expect(cancels(kiln)).toHaveLength(1);
	expect(starts(kiln)).toHaveLength(1);
	expect(kiln.firing).toBeNull();
});

test("the start dialog retries a stop after the kiln has gone idle", async () => {
	const kiln = fakeKiln([bisque]);
	kiln.running = true;
	kiln.endFailures = 1;
	await openStart();
	fireEvent.click(
		await within(dialog()).findByRole("button", { name: "Stop firing" })
	);
	fireEvent.click(
		await within(dialog()).findByRole("button", { name: "Stop last firing" })
	);
	await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
	expect(cancels(kiln)).toHaveLength(2);
	expect(kiln.endPending).toBe(false);
	expect(starts(kiln)).toEqual([]);
});

test("an idle poll before a failed stop only permits retry until another firing appears", async () => {
	const kiln = fakeKiln();
	kiln.running = true;
	const { client } = renderApp("/status");
	await screen.findByText("Step 1 of 3");
	fireEvent.click(screen.getByRole("button", { name: "Stop firing" }));
	await screen.findByRole("alertdialog");
	const stop = Promise.withResolvers<Response>();
	kiln.fetch.mockReturnValueOnce(stop.promise);
	fireEvent.click(dialogButton("Stop firing"));
	await screen.findByText("Stopping…");
	kiln.running = false;
	await act(() => client.refetchQueries());
	await screen.findByText("The firing has changed");
	stop.resolve(error(500, ERROR_REASONS.endFailed));
	await within(dialog()).findByText("The heater is off", { exact: false });
	expect(dialogButton("Stop firing").disabled).toBe(false);

	// Even a return to the same id after idle needs a new confirmation.
	kiln.running = true;
	await act(() => client.refetchQueries());
	await within(dialog()).findByText("The firing has changed");
	expect(
		within(dialog()).queryByRole("button", { name: "Stop firing" })
	).toBeNull();
});
