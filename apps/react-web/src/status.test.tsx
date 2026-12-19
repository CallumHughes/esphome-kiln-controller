import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import finished from "../../../packages/contract/fixtures/state/finished.json";
import heating from "../../../packages/contract/fixtures/state/heating-ramp.json";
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
