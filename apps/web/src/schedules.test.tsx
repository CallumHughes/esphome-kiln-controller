import type {
	SavedSchedule,
	ScheduleStep,
} from "@esphome-kiln-controller/contract";
import { LIBRARY_ERRORS } from "@esphome-kiln-controller/contract";
import { onlineManager } from "@tanstack/react-query";
import {
	act,
	cleanup,
	fireEvent,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { error, fakeKiln, renderApp } from "./test-kiln";

afterEach(() => {
	cleanup();
});

const BISQUE = /Bisque/u;
const STEP_RANGE = /Use 1 to/u;
const FIRING = /The kiln is firing or heating/u;
const CHANGED = /changed in another browser/u;
const UNREACHABLE = /Could not reach the kiln/u;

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
	// The schedule's page is its form, with nothing to save until it changes.
	const steps = screen.getByRole("list", { name: "Schedule steps" });
	expect(within(steps).getAllByRole("listitem")).toHaveLength(2);
	expect(screen.getByLabelText("Step 2 Ramp (°C/h)")).toHaveProperty(
		"value",
		"150"
	);
	expect(screen.getByLabelText("Step 2 Hold (min)")).toHaveProperty(
		"value",
		"15"
	);
	expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
	// A schedule's page is full-screen: no header navigation.
	expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
});

test("creates a schedule on its own page without starting a firing", async () => {
	const kiln = fakeKiln();
	renderApp();
	await screen.findByText("No saved schedules");
	fireEvent.click(screen.getByRole("link", { name: "Create schedule" }));
	const save = await screen.findByRole("button", { name: "Save schedule" });
	fireEvent.click(save);
	expect(screen.getByText("Enter a name.")).toBeDefined();
	expect(screen.getAllByText(STEP_RANGE)).toHaveLength(2);
	const input = (label: string) => screen.getByLabelText(label);
	fireEvent.change(input("Schedule name"), { target: { value: "  Candle " } });
	fireEvent.change(input("Step 1 Ramp (°C/h)"), { target: { value: "60" } });
	fireEvent.change(input("Step 1 Target (°C)"), { target: { value: "120" } });
	fireEvent.change(input("Step 1 Hold (min)"), { target: { value: "480" } });
	fireEvent.click(save);
	expect(
		await screen.findByRole("heading", { name: "Candle", level: 1 })
	).toBeDefined();
	expect(input("Step 1 Hold (min)")).toHaveProperty("value", "480");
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
	type("Schedule name", "Bisque 04");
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
	// The page that had focus is gone, so the list's heading takes it.
	await waitFor(() =>
		expect(document.activeElement).toBe(
			screen.getByRole("heading", { name: "Schedules", level: 1 })
		)
	);
});

test("deletes from the list and moves focus to its heading", async () => {
	const kiln = fakeKiln([bisque, { ...bisque, name: "Glaze" }]);
	renderApp();
	await screen.findByRole("list", { name: "Saved schedules" });
	const heading = screen.getByRole("heading", { name: "Schedules", level: 1 });
	// An open dialog hides the page and can take focus back, so the heading
	// must get focus only once it has closed.
	const hiddenOnFocus: boolean[] = [];
	heading.addEventListener("focus", () =>
		hiddenOnFocus.push(heading.closest('[aria-hidden="true"]') !== null)
	);
	openMenu("Bisque", "Delete");
	fireEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Delete schedule",
		})
	);
	await waitFor(() => expect(screen.queryByText("Bisque")).toBeNull());
	expect(kiln.entries.size).toBe(1);
	await waitFor(() => expect(document.activeElement).toBe(heading));
	expect(hiddenOnFocus).toEqual([false]);
});

test("keeps the form and explains a refusal while the kiln is firing", async () => {
	const kiln = fakeKiln([bisque]);
	kiln.busy = true;
	renderApp();
	await screen.findByRole("list", { name: "Saved schedules" });
	openMenu("Bisque", "Rename");
	type("Schedule name", "Bisque 2");
	press("Rename");
	expect(await within(dialog()).findByText(FIRING)).toBeDefined();
	expect(field("Schedule name").value).toBe("Bisque 2");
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
	type("Schedule name", "My bisque");
	press("Rename");
	expect(await within(dialog()).findByText(CHANGED)).toBeDefined();
	expect(kiln.entries.get("1-1")?.name).toBe("Their bisque");
	expect(kiln.requests.filter((request) => request.startsWith("POST"))).toEqual(
		[]
	);
});

test("a refresh cannot change which revision is confirmed for deletion", async () => {
	const kiln = fakeKiln([bisque]);
	const { client } = renderApp("/schedules/1-1");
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
	await screen.findByRole("heading", { name: "Bisque", level: 1 });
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
	const { client } = renderApp("/schedules/1-1");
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
	const { client } = renderApp();
	await screen.findByText("Bisque");
	openMenu("Bisque", "Rename");
	type("Schedule name", "Offline edit");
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
	const { client } = renderApp();
	await screen.findByText("Bisque");
	openMenu("Bisque", "Rename");
	type("Schedule name", "Cancelled edit");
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
	type("Schedule name", "New name");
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
	expect(screen.getByRole("link", { name: "Create schedule" })).toBeDefined();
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
