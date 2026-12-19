import type {
	SavedSchedule,
	ScheduleStep,
} from "@esphome-kiln-controller/contract";
import { LIBRARY_ERRORS } from "@esphome-kiln-controller/contract";
import {
	onlineManager,
	QueryClient,
	QueryClientProvider,
} from "@tanstack/react-query";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router";
import type { Mock } from "vitest";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "./app";

afterEach(() => {
	cleanup();
});

const LIBRARY_PATH =
	/^\/kiln\/schedules(?:\/(?<id>[^/]+))?(?<remove>\/delete)?$/u;
const BISQUE = /Bisque/u;
const STEP_RANGE = /Enter a whole number from 1 to/u;
const FIRING = /The kiln is firing or heating/u;
const CHANGED = /changed in another browser/u;
const UNREACHABLE = /Could not reach the kiln/u;

const error = (status: number, reason: string) =>
	Response.json({ status: "error", reason }, { status });

interface FakeKiln {
	busy: boolean;
	down: boolean;
	entries: Map<string, SavedSchedule>;
	fetch: Mock<typeof fetch>;
	requests: string[];
}

/** A kiln library in memory, with the API's revision and name rules. */
function fakeKiln(initial: Omit<SavedSchedule, "id" | "revision">[] = []) {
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

function renderApp(path = "/") {
	const client = new QueryClient({
		defaultOptions: { queries: { gcTime: Number.POSITIVE_INFINITY } },
	});
	render(
		<QueryClientProvider client={client}>
			<MemoryRouter initialEntries={[path]}>
				<App />
			</MemoryRouter>
		</QueryClientProvider>
	);
	return client;
}

const bisque: { name: string; schedule: ScheduleStep[] } = {
	name: "Bisque",
	schedule: [
		[100, 600, 0],
		[150, 950, 15],
	],
};

function openMenu(name: string, item: string) {
	fireEvent.click(
		screen.getByRole("button", { name: `More actions for ${name}` })
	);
	fireEvent.click(screen.getByRole("menuitem", { name: item }));
}

const dialog = () => screen.getByRole("dialog");
const field = (label: string) =>
	within(dialog()).getByLabelText(label) as HTMLInputElement;
const type = (label: string, value: string) =>
	fireEvent.change(field(label), { target: { value } });
const press = (name: string) =>
	fireEvent.click(within(dialog()).getByRole("button", { name }));

test("lists saved schedules and opens one to show its steps", async () => {
	fakeKiln([bisque, { name: "Glaze", schedule: [[200, 1220, 10]] }]);
	renderApp();
	const list = await screen.findByRole("list", { name: "Saved schedules" });
	expect(within(list).getAllByRole("listitem")).toHaveLength(2);
	expect(within(list).getByText("2 steps")).toBeDefined();
	fireEvent.click(within(list).getByRole("link", { name: BISQUE }));
	expect(
		await screen.findByRole("heading", { name: "Bisque", level: 1 })
	).toBeDefined();
	const steps = screen.getByRole("list", { name: "Schedule steps" });
	expect(within(steps).getAllByRole("listitem")[1]?.textContent).toBe(
		"Step 2150 °C/hTarget 950 °CHold 15 min"
	);
	expect(screen.getByRole("link", { name: "Schedules" })).toHaveProperty(
		"ariaCurrent",
		"page"
	);
});

test("creates a schedule with one step without starting a firing", async () => {
	const kiln = fakeKiln();
	renderApp();
	await screen.findByText("No saved schedules");
	fireEvent.click(screen.getByRole("button", { name: "Create schedule" }));
	press("Save schedule");
	expect(within(dialog()).getByText("Enter a name.")).toBeDefined();
	expect(within(dialog()).getAllByText(STEP_RANGE)).toHaveLength(2);
	type("Name", "  Candle ");
	type("Ramp (°C/h)", "60");
	type("Target (°C)", "120");
	type("Hold (min)", "480");
	press("Save schedule");
	expect(
		await screen.findByRole("heading", { name: "Candle", level: 1 })
	).toBeDefined();
	expect(screen.getByText("Hold 480 min")).toBeDefined();
	const writes = kiln.requests.filter((request) => request.startsWith("POST"));
	expect(writes).toEqual(["POST /kiln/schedules"]);
	const post = kiln.fetch.mock.calls.find(
		([, init]) => init?.method === "POST"
	);
	expect(JSON.parse(String(post?.[1]?.body))).toEqual({
		name: "Candle",
		schedule: [[60, 120, 480]],
	});
	expect(
		kiln.requests.some((request) => request.includes("/kiln/schedule/"))
	).toBe(false);
});

test("renames and duplicates from the list", async () => {
	const kiln = fakeKiln([bisque]);
	renderApp();
	await screen.findByRole("list", { name: "Saved schedules" });
	openMenu("Bisque", "Rename");
	type("Name", "Bisque 04");
	press("Rename");
	expect(await screen.findByText("Bisque 04")).toBeDefined();
	expect(kiln.entries.get("1-1")).toMatchObject({
		revision: 2,
		name: "Bisque 04",
		schedule: bisque.schedule,
	});
	openMenu("Bisque 04", "Duplicate");
	expect(field("Name of copy").value).toBe("Bisque 04 copy");
	press("Duplicate");
	expect(await screen.findByText("Bisque 04 copy")).toBeDefined();
	expect(kiln.entries.get("2-1")?.schedule).toEqual(bisque.schedule);
});

test("deletes only after confirmation", async () => {
	const kiln = fakeKiln([bisque]);
	renderApp("/schedules/1-1");
	await screen.findByRole("heading", { name: "Bisque", level: 1 });
	fireEvent.click(screen.getByRole("button", { name: "Delete" }));
	const alert = await screen.findByRole("alertdialog");
	expect(within(alert).getByText("Delete “Bisque”?")).toBeDefined();
	fireEvent.click(within(alert).getByRole("button", { name: "Cancel" }));
	await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
	expect(kiln.entries.size).toBe(1);
	fireEvent.click(screen.getByRole("button", { name: "Delete" }));
	fireEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Delete schedule",
		})
	);
	expect(await screen.findByText("No saved schedules")).toBeDefined();
	expect(kiln.requests).toContain("POST /kiln/schedules/1-1/delete");
	expect(kiln.entries.size).toBe(0);
});

test("keeps the form and explains a refusal while the kiln is firing", async () => {
	const kiln = fakeKiln([bisque]);
	kiln.busy = true;
	renderApp();
	await screen.findByRole("list", { name: "Saved schedules" });
	openMenu("Bisque", "Rename");
	type("Name", "Bisque 2");
	press("Rename");
	expect(await within(dialog()).findByText(FIRING)).toBeDefined();
	expect(field("Name").value).toBe("Bisque 2");
	kiln.busy = false;
	press("Rename");
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(screen.getByText("Bisque 2")).toBeDefined();
});

test("refuses to overwrite a change made in another browser", async () => {
	const kiln = fakeKiln([bisque]);
	renderApp();
	await screen.findByRole("list", { name: "Saved schedules" });
	// Another browser renames it after this one loaded the list.
	const saved = kiln.entries.get("1-1") as SavedSchedule;
	kiln.entries.set("1-1", { ...saved, revision: 2, name: "Their bisque" });
	openMenu("Bisque", "Rename");
	// Wait for the form's library refetch to finish before submitting.
	await screen.findByText("Their bisque");
	type("Name", "My bisque");
	press("Rename");
	expect(await within(dialog()).findByText(CHANGED)).toBeDefined();
	expect(kiln.entries.get("1-1")?.name).toBe("Their bisque");
	expect(kiln.requests.filter((request) => request.startsWith("POST"))).toEqual(
		[]
	);
});

test("a refresh cannot change which revision is confirmed for deletion", async () => {
	const kiln = fakeKiln([bisque]);
	const client = renderApp("/schedules/1-1");
	fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
	const alert = await screen.findByRole("alertdialog");
	const updated = { ...bisque, id: "1-1", revision: 2, name: "New name" };
	kiln.entries.set(updated.id, updated);
	await act(() => client.refetchQueries());
	await screen.findByText(updated.name);
	expect(within(alert).getByText("Delete “Bisque”?")).toBeDefined();
	fireEvent.click(
		within(alert).getByRole("button", { name: "Delete schedule" })
	);
	expect(await within(alert).findByText(CHANGED)).toBeDefined();
	expect(kiln.entries.get(updated.id)).toEqual(updated);
	fireEvent.click(within(alert).getByRole("button", { name: "Cancel" }));
	fireEvent.click(screen.getByRole("button", { name: "Delete" }));
	expect(await screen.findByText("Delete “New name”?")).toBeDefined();
});

test("duplicates the revision listed even when older steps are cached", async () => {
	const kiln = fakeKiln([bisque]);
	renderApp("/schedules/1-1");
	await screen.findByText("2 steps");
	const updated: SavedSchedule = {
		id: "1-1",
		revision: 2,
		name: "Bisque",
		schedule: [[200, 1100, 20]],
	};
	kiln.entries.set(updated.id, updated);
	fireEvent.click(screen.getByRole("link", { name: "All schedules" }));
	await screen.findByText("1 step");
	openMenu("Bisque", "Duplicate");
	press("Duplicate");
	await screen.findByText("Bisque copy");
	expect(kiln.entries.get("2-1")?.schedule).toEqual(updated.schedule);
});

test("refuses to duplicate a source changed while the dialog was open", async () => {
	const kiln = fakeKiln([bisque]);
	const client = renderApp("/schedules/1-1");
	fireEvent.click(await screen.findByRole("button", { name: "Duplicate" }));
	kiln.entries.set("1-1", {
		...bisque,
		id: "1-1",
		revision: 2,
		name: "Edited",
	});
	await act(() => client.refetchQueries());
	await screen.findByText("Edited");
	press("Duplicate");
	expect(await within(dialog()).findByText(CHANGED)).toBeDefined();
	expect(kiln.entries.size).toBe(1);
});

test("an offline rename fails without queuing a write on reconnect", async () => {
	const kiln = fakeKiln([bisque]);
	const client = renderApp();
	await screen.findByText("Bisque");
	openMenu("Bisque", "Rename");
	type("Name", "Offline edit");
	onlineManager.setOnline(false);
	try {
		kiln.down = true;
		press("Rename");
		await within(dialog()).findByText(UNREACHABLE);
		press("Cancel");
	} finally {
		kiln.down = false;
		onlineManager.setOnline(true);
	}
	await waitFor(() => expect(client.isMutating()).toBe(0));
	expect(kiln.requests.filter((request) => request.startsWith("POST"))).toEqual(
		[]
	);
});

test("cancelling during a slow read prevents a later rename", async () => {
	const kiln = fakeKiln([bisque]);
	const client = renderApp();
	await screen.findByText("Bisque");
	openMenu("Bisque", "Rename");
	type("Name", "Cancelled edit");
	const read = Promise.withResolvers<Response>();
	kiln.fetch.mockReturnValueOnce(read.promise);
	press("Rename");
	await within(dialog()).findByText("Checking…");
	press("Cancel");
	read.resolve(Response.json(kiln.entries.get("1-1")));
	await waitFor(() => expect(client.isMutating()).toBe(0));
	expect(kiln.requests.filter((request) => request.startsWith("POST"))).toEqual(
		[]
	);
});

test("stops offering cancellation once a rename has been sent", async () => {
	const kiln = fakeKiln([bisque]);
	renderApp();
	await screen.findByText("Bisque");
	openMenu("Bisque", "Rename");
	type("Name", "New name");
	const write = Promise.withResolvers<Response>();
	kiln.fetch
		.mockResolvedValueOnce(Response.json(kiln.entries.get("1-1")))
		.mockReturnValueOnce(write.promise);
	press("Rename");
	await within(dialog()).findByText("Saving…");
	expect(
		within(dialog()).getByRole("button", { name: "Cancel" })
	).toHaveProperty("disabled", true);
	write.resolve(error(409, LIBRARY_ERRORS.busy));
	await within(dialog()).findByText(FIRING);
	press("Cancel");
	expect(screen.queryByRole("dialog")).toBeNull();
});

test("reports a duplicate name from the kiln", async () => {
	const kiln = fakeKiln([bisque]);
	renderApp();
	await screen.findByRole("list", { name: "Saved schedules" });
	// Saved elsewhere after this list loaded, so only the kiln knows.
	kiln.entries.set("9-1", {
		id: "9-1",
		revision: 1,
		name: "Bisque copy",
		schedule: [[1, 2, 0]],
	});
	openMenu("Bisque", "Duplicate");
	press("Duplicate");
	expect(
		await within(dialog()).findByText(
			"A schedule with this name already exists."
		)
	).toBeDefined();
	expect(field("Name of copy").getAttribute("aria-invalid")).toBe("true");
});

test("offers a retry when the library can't be loaded", async () => {
	const kiln = fakeKiln([bisque]);
	kiln.down = true;
	renderApp();
	expect(
		await screen.findByText("Could not load saved schedules.")
	).toBeDefined();
	// Creating doesn't depend on the list having loaded.
	expect(
		screen.getByRole("button", { name: "Create schedule" })
	).toHaveProperty("disabled", false);
	kiln.down = false;
	act(() => {
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
	});
	expect(
		await screen.findByRole("list", { name: "Saved schedules" })
	).toBeDefined();
});

test("shows when a schedule no longer exists", async () => {
	fakeKiln();
	renderApp("/schedules/4-2");
	expect(await screen.findByText("Schedule not found")).toBeDefined();
});
