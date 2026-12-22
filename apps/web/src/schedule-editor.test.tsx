import type {
	SavedSchedule,
	ScheduleStep,
} from "@esphome-kiln-controller/contract";
import type { QueryClient } from "@tanstack/react-query";
import {
	act,
	cleanup,
	fireEvent,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import {
	LIBRARY_LIMITS,
	libraryKey,
	scheduleKey,
} from "./lib/schedule-library";
import type { FakeKiln } from "./test-kiln";
import { fakeKiln, renderApp } from "./test-kiln";

afterEach(() => {
	cleanup();
});

const FIRING = /The kiln is firing or heating/u;
const UNREACHABLE = /Could not reach the kiln/u;
const CONFLICT = "This schedule was changed in another browser.";
const LOAD_LATEST = "Discard my edits and load latest";

const bisque: { name: string; schedule: ScheduleStep[] } = {
	name: "Bisque",
	schedule: [
		[100, 600, 0],
		[150, 950, 15],
	],
};

const input = (label: string) =>
	screen.getByLabelText(label) as HTMLInputElement;
const type = (label: string, value: string) =>
	fireEvent.change(input(label), { target: { value } });
const press = (name: string) =>
	fireEvent.click(screen.getByRole("button", { name }));
const button = (name: string) =>
	screen.getByRole("button", { name }) as HTMLButtonElement;

function writes(kiln: FakeKiln) {
	return kiln.fetch.mock.calls
		.filter(([, init]) => init?.method === "POST")
		.map(([url, init]) => ({
			url: String(url),
			body: JSON.parse(String(init?.body)),
		}));
}

async function openSchedule(path = "/schedules/1-1") {
	const rendered = renderApp(path);
	await screen.findByRole("heading", { name: "Bisque", level: 1 });
	return rendered;
}

const saveChanges = () =>
	screen.queryByRole("button", { name: "Save changes" });

test("creates a schedule with several steps and never starts a firing", async () => {
	const kiln = fakeKiln();
	renderApp("/new");
	type("Schedule name", "Glaze");
	type("Step 1 Ramp (°C/h)", "100");
	type("Step 1 Target (°C)", "600");
	press("Add step");
	// The new step starts from the previous ramp, with focus on it.
	expect(document.activeElement).toBe(input("Step 2 Ramp (°C/h)"));
	expect(input("Step 2 Ramp (°C/h)").value).toBe("100");
	type("Step 2 Ramp (°C/h)", "300");
	type("Step 2 Target (°C)", "1220");
	type("Step 2 Hold (min)", "10");
	press("Add step");
	type("Step 3 Target (°C)", "1000");
	press("Move step 3 up");
	await act(() => {
		press("Save schedule");
	});
	expect(
		screen.getByRole("heading", { name: "Glaze", level: 1 })
	).toBeDefined();
	expect(writes(kiln)).toEqual([
		{
			url: "/kiln/schedules",
			body: {
				name: "Glaze",
				schedule: [
					[100, 600, 0],
					[300, 1000, 0],
					[300, 1220, 10],
				],
			},
		},
	]);
	expect(kiln.requests.some((request) => request.includes("/schedule/"))).toBe(
		false
	);
	expect(kiln.requests).not.toContain("POST /kiln/schedule");
});

test("confirms a new or duplicated schedule and focuses its heading", async () => {
	fakeKiln([bisque]);
	const { router } = renderApp("/new");
	type("Schedule name", "Glaze");
	type("Step 1 Ramp (°C/h)", "100");
	type("Step 1 Target (°C)", "600");
	press("Save schedule");
	const created = await screen.findByRole("heading", {
		name: "Glaze",
		level: 1,
	});
	await waitFor(() => expect(document.activeElement).toBe(created));
	expect(screen.getByText("Saved to the kiln.")).toBeDefined();
	// Coming back to the page later doesn't confirm the save again.
	await waitFor(() => expect(router.state.location.state).toBeNull());

	press("Duplicate");
	const dialog = await screen.findByRole("dialog");
	fireEvent.click(within(dialog).getByRole("button", { name: "Duplicate" }));
	const copy = await screen.findByRole("heading", {
		name: "Glaze copy",
		level: 1,
	});
	await waitFor(() => expect(document.activeElement).toBe(copy));
	expect(screen.getByText("Saved to the kiln.")).toBeDefined();
});

const DUPLICATE = "A schedule with this name already exists.";

// Reads the list again and lets the page render it: React Query tells
// components about new data on the next tick.
const rereadLibrary = (client: QueryClient) =>
	act(async () => {
		await client.refetchQueries({ queryKey: libraryKey, exact: true });
		await new Promise((resolve) => setTimeout(resolve, 0));
	});

// The kiln stores the schedule, but its answer waits for `answer()`. Reading
// the list in between already includes the new schedule.
function holdCreate(kiln: FakeKiln, name: string) {
	const saved: SavedSchedule = {
		id: "2-1",
		revision: 1,
		name,
		schedule: [[100, 600, 0]],
	};
	const answer = Promise.withResolvers<Response>();
	kiln.fetch.mockImplementationOnce(() => {
		kiln.entries.set(saved.id, saved);
		return answer.promise;
	});
	return { answer: () => answer.resolve(Response.json(saved)) };
}

test("a new schedule isn't its own duplicate, or saved twice, before its page opens", async () => {
	const kiln = fakeKiln([bisque]);
	const { client, router } = renderApp("/new");
	await waitFor(() => expect(client.isFetching()).toBe(0));
	type("Schedule name", "Glaze");
	type("Step 1 Ramp (°C/h)", "100");
	type("Step 1 Target (°C)", "600");
	const { answer } = holdCreate(kiln, "Glaze");
	// Hold the navigation too, as a slow device does.
	const navigate = vi.spyOn(router, "navigate").mockResolvedValue();
	press("Save schedule");
	await screen.findByText("Saving…");
	const noProblems = () => {
		expect(screen.queryByText("Fix 1 problem before saving.")).toBeNull();
		expect(screen.queryByText(DUPLICATE)).toBeNull();
	};

	await rereadLibrary(client);
	expect(client.getQueryData(libraryKey)).toHaveLength(2);
	noProblems();

	answer();
	await waitFor(() => expect(navigate).toHaveBeenCalled());
	await waitFor(() => expect(client.isFetching()).toBe(0));
	noProblems();
	fireEvent.submit(screen.getByRole("form", { name: "Schedule" }));
	await rereadLibrary(client);
	expect(writes(kiln)).toHaveLength(1);
});

test("a copy isn't its own duplicate while it saves", async () => {
	const kiln = fakeKiln([bisque]);
	const { client } = await openSchedule();
	await waitFor(() => expect(client.isFetching()).toBe(0));
	press("Duplicate");
	const dialog = await screen.findByRole("dialog");
	const write = Promise.withResolvers<Response>();
	const send = kiln.fetch.getMockImplementation();
	kiln.fetch.mockImplementation(async (url, init) => {
		const response = await (send as typeof fetch)(url, init);
		return init?.method === "POST"
			? write.promise.then(() => response)
			: response;
	});
	fireEvent.click(within(dialog).getByRole("button", { name: "Duplicate" }));
	await waitFor(() => expect(kiln.entries.size).toBe(2));
	await rereadLibrary(client);
	expect(client.getQueryData(libraryKey)).toHaveLength(2);
	expect(screen.queryByText(DUPLICATE)).toBeNull();
	write.resolve(new Response());
	await screen.findByRole("heading", { name: "Bisque copy", level: 1 });
});

test("protects a pending creation and still opens the saved schedule", async () => {
	const kiln = fakeKiln();
	const { router } = renderApp("/new");
	type("Schedule name", "Bisque");
	type("Step 1 Ramp (°C/h)", "100");
	type("Step 1 Target (°C)", "600");
	const write = Promise.withResolvers<Response>();
	kiln.fetch.mockReturnValueOnce(write.promise);
	press("Save schedule");
	await screen.findByText("Saving…");
	expect(input("Schedule name").matches(":disabled")).toBe(true);
	expect(input("Step 1 Target (°C)").matches(":disabled")).toBe(true);
	expect(button("Add step").matches(":disabled")).toBe(true);
	fireEvent.click(screen.getByRole("link", { name: "All schedules" }));
	expect(screen.queryByRole("alertdialog")).toBeNull();
	expect(router.state.location.pathname).toBe("/new");

	const saved: SavedSchedule = {
		id: "1-1",
		revision: 1,
		name: "Bisque",
		schedule: [[100, 600, 0]],
	};
	kiln.entries.set(saved.id, saved);
	write.resolve(Response.json(saved));
	await screen.findByRole("heading", { name: "Bisque", level: 1 });
	expect(router.state.location.pathname).toBe("/schedules/1-1");
	expect(input("Schedule name").matches(":disabled")).toBe(false);
});

test("a late background read cannot roll back the saved revision", async () => {
	const kiln = fakeKiln([bisque]);
	const { client } = await openSchedule();
	const queryKey = scheduleKey("1-1");
	const old = Response.json(kiln.entries.get("1-1"));
	const read = Promise.withResolvers<Response>();
	kiln.fetch.mockReturnValueOnce(read.promise);
	const refresh = client.refetchQueries({ queryKey });
	type("Step 1 Target (°C)", "1000");
	press("Save changes");
	await screen.findByText("Saved to the kiln.");
	read.resolve(old);
	await refresh;
	expect(client.getQueryData(queryKey)).toEqual(kiln.entries.get("1-1"));
	expect(input("Step 1 Target (°C)").value).toBe("1000");
});

test("saves edited and reordered steps over the revision that was loaded", async () => {
	const kiln = fakeKiln([bisque]);
	await openSchedule();
	expect(input("Step 2 Target (°C)").value).toBe("950");
	expect(saveChanges()).toBeNull();
	type("Step 1 Hold (min)", "5");
	press("Move step 2 up");
	expect(document.activeElement).toBe(button("Move step 1 down"));
	press("Save changes");
	expect(await screen.findByText("Saved to the kiln.")).toBeDefined();
	// Saving stays on the page, which now shows the new revision.
	expect(saveChanges()).toBeNull();
	expect(input("Step 1 Target (°C)").value).toBe("950");
	expect(document.activeElement).toBe(
		screen.getByRole("heading", { name: "Bisque", level: 1 })
	);
	expect(writes(kiln)).toEqual([
		{
			url: "/kiln/schedules/1-1",
			body: {
				revision: 1,
				name: "Bisque",
				schedule: [
					[150, 950, 15],
					[100, 600, 5],
				],
			},
		},
	]);
	expect(kiln.entries.get("1-1")?.revision).toBe(2);
});

test("blocks saving invalid values and focuses the first one", async () => {
	const kiln = fakeKiln([bisque]);
	await openSchedule();
	type("Step 2 Target (°C)", "2000");
	type("Step 2 Ramp (°C/h)", "12.5");
	// Errors wait until a field has been left or a save attempted.
	expect(screen.queryByText("Use 1 to 1400.")).toBeNull();
	press("Save changes");
	expect(screen.getByText("Fix 2 problems before saving.")).toBeDefined();
	expect(screen.getByText("Use 1 to 1400.")).toBeDefined();
	expect(screen.getByText("Use 1 to 9999.")).toBeDefined();
	expect(document.activeElement).toBe(input("Step 2 Ramp (°C/h)"));
	expect(input("Step 2 Target (°C)").getAttribute("aria-invalid")).toBe("true");
	expect(writes(kiln)).toEqual([]);
});

test("shows a field's error once it has been left", async () => {
	fakeKiln([bisque]);
	await openSchedule();
	type("Step 1 Ramp (°C/h)", "0");
	fireEvent.blur(input("Step 1 Ramp (°C/h)"));
	expect(screen.getByText("Use 1 to 9999.")).toBeDefined();
});

test("keeps every edit when the kiln is busy, then saves on retry", async () => {
	const kiln = fakeKiln([bisque]);
	await openSchedule();
	type("Schedule name", "Bisque slow");
	type("Step 2 Ramp (°C/h)", "80");
	press("Add step");
	type("Step 3 Target (°C)", "500");
	kiln.busy = true;
	press("Save changes");
	expect(await screen.findByText(FIRING)).toBeDefined();
	expect(screen.getByText("Estimated duration · 16h 3m")).toBeDefined();
	expect(input("Schedule name").value).toBe("Bisque slow");
	expect(input("Step 2 Ramp (°C/h)").value).toBe("80");
	expect(input("Step 3 Target (°C)").value).toBe("500");
	kiln.busy = false;
	press("Save changes");
	expect(
		await screen.findByRole("heading", { name: "Bisque slow", level: 1 })
	).toBeDefined();
	expect(saveChanges()).toBeNull();
	expect(kiln.entries.get("1-1")?.schedule).toEqual([
		[100, 600, 0],
		[80, 950, 15],
		[80, 500, 0],
	]);
});

test("keeps the draft when the kiln can't be reached", async () => {
	const kiln = fakeKiln([bisque]);
	await openSchedule();
	type("Step 1 Target (°C)", "650");
	kiln.down = true;
	press("Save changes");
	expect(await screen.findByText(UNREACHABLE)).toBeDefined();
	expect(input("Step 1 Target (°C)").value).toBe("650");
	press("Discard changes");
	expect(screen.queryByText(UNREACHABLE)).toBeNull();
	type("Step 1 Target (°C)", "700");
	expect(screen.queryByText(UNREACHABLE)).toBeNull();
});

test("undoing the last edit also clears the failed save", async () => {
	const kiln = fakeKiln([bisque]);
	await openSchedule();
	kiln.busy = true;
	type("Schedule name", "Glaze");
	press("Save changes");
	await screen.findByText(FIRING);
	type("Schedule name", "Bisque");
	expect(saveChanges()).toBeNull();
	type("Schedule name", "Glaze 6");
	expect(screen.queryByText(FIRING)).toBeNull();
});

async function conflict() {
	const kiln = fakeKiln([bisque]);
	const { client } = await openSchedule();
	const theirs: SavedSchedule = {
		id: "1-1",
		revision: 2,
		name: "Bisque",
		schedule: [[200, 1000, 30]],
	};
	kiln.entries.set(theirs.id, theirs);
	type("Step 1 Target (°C)", "650");
	press("Save changes");
	await screen.findByText(CONFLICT);
	await waitFor(() => expect(client.isFetching()).toBe(0));
	return { kiln, theirs };
}

test("discarding a conflicted draft clears the warning for the next edit", async () => {
	await conflict();
	press("Discard changes");
	await waitFor(() => expect(input("Step 1 Target (°C)").value).toBe("1000"));
	expect(screen.queryByText(CONFLICT)).toBeNull();
	type("Step 1 Hold (min)", "45");
	expect(screen.queryByText(CONFLICT)).toBeNull();
});

test("a failed load keeps the conflict and draft even with cached data", async () => {
	const { kiln, theirs } = await conflict();
	expect(input("Step 1 Target (°C)").value).toBe("650");
	expect(kiln.entries.get("1-1")).toEqual(theirs);
	kiln.down = true;
	press(LOAD_LATEST);
	await screen.findByText("Could not load this schedule.");
	expect(screen.getByText(CONFLICT)).toBeDefined();
	expect(input("Step 1 Target (°C)").value).toBe("650");
	kiln.down = false;
	press(LOAD_LATEST);
	await waitFor(() => expect(input("Step 1 Target (°C)").value).toBe("1000"));
	expect(screen.queryByText(CONFLICT)).toBeNull();
	expect(screen.queryByLabelText("Step 2 Target (°C)")).toBeNull();
	expect(saveChanges()).toBeNull();
	type("Step 1 Hold (min)", "45");
	press("Save changes");
	await screen.findByText("Saved to the kiln.");
	expect(writes(kiln).at(-1)?.body.revision).toBe(2);
});

test("asks before leaving with unsaved edits", async () => {
	fakeKiln([bisque]);
	await openSchedule();
	type("Step 1 Ramp (°C/h)", "90");
	fireEvent.click(screen.getByRole("link", { name: "All schedules" }));
	const ask = await screen.findByRole("alertdialog", {
		name: "Discard unsaved changes?",
	});
	fireEvent.click(within(ask).getByRole("button", { name: "Keep editing" }));
	await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
	expect(input("Step 1 Ramp (°C/h)").value).toBe("90");

	fireEvent.click(screen.getByRole("link", { name: "All schedules" }));
	fireEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Discard changes",
		})
	);
	expect(
		await screen.findByRole("list", { name: "Saved schedules" })
	).toBeDefined();
});

test("discards edits in place and leaves without asking", async () => {
	const kiln = fakeKiln([bisque]);
	await openSchedule();
	type("Schedule name", "Renamed");
	press("Add step");
	expect(button("Duplicate").disabled).toBe(true);
	press("Discard changes");
	expect(input("Schedule name").value).toBe("Bisque");
	expect(screen.queryByLabelText("Step 3 Ramp (°C/h)")).toBeNull();
	expect(saveChanges()).toBeNull();
	expect(document.activeElement).toBe(input("Schedule name"));
	expect(button("Duplicate").disabled).toBe(false);
	fireEvent.click(screen.getByRole("link", { name: "All schedules" }));
	expect(
		await screen.findByRole("list", { name: "Saved schedules" })
	).toBeDefined();
	expect(screen.queryByRole("alertdialog")).toBeNull();
	expect(writes(kiln)).toEqual([]);
});

test("doesn't ask after a successful save", async () => {
	fakeKiln([bisque]);
	await openSchedule();
	type("Step 1 Ramp (°C/h)", "90");
	press("Save changes");
	await screen.findByText("Saved to the kiln.");
	fireEvent.click(screen.getByRole("link", { name: "All schedules" }));
	expect(
		await screen.findByRole("list", { name: "Saved schedules" })
	).toBeDefined();
	expect(screen.queryByRole("alertdialog")).toBeNull();
});

test("deletes with unsaved edits without asking twice", async () => {
	const kiln = fakeKiln([bisque]);
	const { client } = await openSchedule();
	type("Step 1 Ramp (°C/h)", "90");
	press("Delete");
	fireEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Delete schedule",
		})
	);
	expect(await screen.findByText("No saved schedules")).toBeDefined();
	expect(screen.queryByRole("alertdialog")).toBeNull();
	expect(kiln.entries.size).toBe(0);
	// Reading the deleted schedule again would show it as deleted elsewhere.
	const deleted = kiln.requests.indexOf("POST /kiln/schedules/1-1/delete");
	expect(kiln.requests.slice(deleted)).not.toContain("GET /kiln/schedules/1-1");
	// Once its page has gone, the cache forgets it.
	await waitFor(() =>
		expect(client.getQueryState(scheduleKey("1-1"))).toBeUndefined()
	);
});

test("shows a newer revision from elsewhere while there are no edits", async () => {
	const kiln = fakeKiln([bisque]);
	const { client } = await openSchedule();
	kiln.entries.set("1-1", {
		id: "1-1",
		revision: 2,
		name: "Bisque",
		schedule: [[200, 1000, 30]],
	});
	await client.refetchQueries();
	await waitFor(() => expect(input("Step 1 Target (°C)").value).toBe("1000"));
	expect(screen.queryByLabelText("Step 2 Target (°C)")).toBeNull();
});

test("keeps at least one step and focuses Add step after removing the last row", () => {
	fakeKiln();
	renderApp("/new");
	expect(button("Remove step 1").disabled).toBe(true);
	expect(button("Move step 1 up").disabled).toBe(true);
	press("Add step");
	expect(button("Remove step 1").disabled).toBe(false);
	press("Remove step 2");
	expect(screen.queryByLabelText("Step 2 Ramp (°C/h)")).toBeNull();
	// Removing the last step moves focus to Add step.
	expect(document.activeElement).toBe(button("Add step"));
});

test("disables Add step when the schedule reaches the library limit", async () => {
	const schedule = Array.from(
		{ length: LIBRARY_LIMITS.steps - 1 },
		(): ScheduleStep => [100, 600, 0]
	);
	fakeKiln([{ name: "Bisque", schedule }]);
	await openSchedule();
	press("Add step");
	expect(screen.getByText("40 steps")).toBeDefined();
	expect(button("Add step").disabled).toBe(true);
	expect(screen.getByText("A schedule can have up to 40 steps.")).toBeDefined();
});

test("Enter moves to the next value and submits from the last one", async () => {
	const kiln = fakeKiln([bisque]);
	await openSchedule();
	fireEvent.keyDown(input("Schedule name"), { key: "Enter" });
	expect(document.activeElement).toBe(input("Step 1 Ramp (°C/h)"));
	fireEvent.keyDown(input("Step 1 Hold (min)"), { key: "Enter" });
	expect(document.activeElement).toBe(input("Step 2 Ramp (°C/h)"));
	expect(input("Step 1 Ramp (°C/h)").getAttribute("inputmode")).toBe("numeric");
	expect(input("Step 1 Ramp (°C/h)").getAttribute("enterkeyhint")).toBe("next");
	expect(writes(kiln)).toEqual([]);
});

test("refuses to create while the library is full", async () => {
	fakeKiln(
		Array.from({ length: 20 }, (_, index) => ({
			name: `Schedule ${index}`,
			schedule: [[100, 600, 0]] as ScheduleStep[],
		}))
	);
	renderApp("/new");
	expect(
		await screen.findByText("The library is full (20 of 20).")
	).toBeDefined();
	expect(button("Save schedule").disabled).toBe(true);
});

function selectCsv(text?: string) {
	const files =
		text === undefined ? [] : [{ text: () => Promise.resolve(text) }];
	fireEvent.change(input("Schedule CSV file"), { target: { files } });
}

test("cancels, retries malformed CSV and corrects invalid steps before saving", async () => {
	const kiln = fakeKiln();
	renderApp("/new");
	type("Schedule name", "Glaze");
	press("Import CSV");
	selectCsv();
	expect(input("Schedule name").value).toBe("Glaze");
	expect(writes(kiln)).toEqual([]);
	type("CSV text", "100,600,0\n12,34");
	press("Import steps");
	await screen.findByText("Row 2 needs three columns: ramp, target, hold.");
	expect(input("Step 1 Ramp (°C/h)").value).toBe("");
	selectCsv("100,600,0\nslow,1500,");
	await waitFor(() =>
		expect(input("CSV text").value).toBe("100,600,0\nslow,1500,")
	);
	press("Import steps");
	await screen.findByText("“slow” is invalid. Use 1 to 9999.");
	await waitFor(() => expect(button("Import CSV").disabled).toBe(false));
	expect(input("Step 2 Target (°C)").getAttribute("aria-invalid")).toBe("true");
	expect(input("Step 2 Hold (min)").getAttribute("aria-invalid")).toBe("true");
	press("Save schedule");
	expect(writes(kiln)).toEqual([]);
	type("Step 2 Ramp (°C/h)", "150");
	type("Step 2 Target (°C)", "950");
	type("Step 2 Hold (min)", "15");
	press("Save schedule");
	await screen.findByRole("heading", { name: "Glaze", level: 1 });
	expect(writes(kiln)).toEqual([
		{ url: "/kiln/schedules", body: { ...bisque, name: "Glaze" } },
	]);
	expect(screen.queryByRole("button", { name: "Import CSV" })).toBeNull();
});

test("pastes headerless steps and keeps them editable", async () => {
	const kiln = fakeKiln();
	renderApp("/new");
	press("Import CSV");
	type("CSV text", "100,600,0\n150,950,15");
	selectCsv();
	press("Import steps");
	await screen.findByLabelText("Step 2 Target (°C)");
	expect(input("Step 2 Target (°C)").value).toBe("950");
	await waitFor(() =>
		expect(document.activeElement).toBe(
			screen.getByRole("heading", { name: "Steps", level: 2 })
		)
	);
	expect(
		screen.getByText("Imported 2 steps. Review before saving.")
	).toBeTruthy();
	expect(writes(kiln)).toEqual([]);
});

test("cancelling a pending read leaves the editor untouched", async () => {
	fakeKiln();
	renderApp("/new");
	press("Import CSV");
	const read = Promise.withResolvers<string>();
	fireEvent.change(input("Schedule CSV file"), {
		target: { files: [{ text: () => read.promise }] },
	});
	press("Cancel");
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	read.resolve("100,600,15");
	await read.promise;
	expect(input("Step 1 Ramp (°C/h)").value).toBe("");
	press("Import CSV");
	expect(input("CSV text").value).toBe("");
	press("Cancel");
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("replaces edited and previously imported steps only on a successful import", async () => {
	const kiln = fakeKiln();
	renderApp("/new");
	type("Schedule name", "Glaze");
	type("Step 1 Ramp (°C/h)", "10");
	press("Add step");
	press("Import CSV");
	type("CSV text", "100,600");
	press("Import steps");
	expect(input("Step 1 Ramp (°C/h)").value).toBe("10");
	press("Cancel");
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(input("Step 1 Ramp (°C/h)").value).toBe("10");
	press("Import CSV");
	type("CSV text", "100,600,15");
	press("Import steps");
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(screen.queryByLabelText("Step 2 Ramp (°C/h)")).toBeNull();
	expect(input("Step 1 Hold (min)").value).toBe("15");
	press("Import CSV");
	type("CSV text", "200,900,0");
	press("Import steps");
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(input("Step 1 Ramp (°C/h)").value).toBe("200");
	expect(input("Step 1 Target (°C)").value).toBe("900");
	expect(input("Step 1 Hold (min)").value).toBe("0");
	expect(input("Schedule name").value).toBe("Glaze");
	expect(writes(kiln)).toEqual([]);
});

test("previews the valid prefix even without a name and recovers after corrections", async () => {
	const kiln = fakeKiln();
	kiln.temperature = null;
	renderApp("/new");
	expect(
		screen.getByText("Complete the first step to preview the schedule.")
	).toBeDefined();
	type("Step 1 Ramp (°C/h)", "100");
	type("Step 1 Target (°C)", "200");
	expect(await screen.findByText("Assuming 20 °C")).toBeDefined();
	press("Add step");
	press("Add step");
	type("Step 3 Target (°C)", "100");
	expect(screen.getByText("Subtotal · Step 1 · 1h 48m")).toBeDefined();
	type("Step 2 Target (°C)", "300");
	expect(screen.getByText("Estimated duration · 4h 48m")).toBeDefined();
	type("Step 2 Hold (min)", "");
	expect(screen.getByText("Subtotal · Step 1 · 1h 48m")).toBeDefined();
	type("Step 1 Ramp (°C/h)", "0");
	expect(screen.queryByRole("slider")).toBeNull();
	expect(screen.queryByText("Subtotal · Step 1 · 1h 48m")).toBeNull();
});

test("uses one rounded reading across edits and saving a revision", async () => {
	const kiln = fakeKiln([bisque]);
	kiln.temperature = 19.8;
	await openSchedule();
	expect(await screen.findByText("Starting at 20 °C")).toBeDefined();
	const slider = screen.getByRole("slider");
	fireEvent.keyDown(slider, { key: "ArrowRight" });
	expect(slider.getAttribute("aria-valuetext")).toBe(
		"Step 1 · Ramp end · 5h 48m · 600 °C"
	);
	kiln.temperature = 300;
	type("Step 1 Target (°C)", "620");
	expect(screen.getByRole("slider").getAttribute("aria-valuenow")).toBe("0");
	press("Save changes");
	await screen.findByText("Saved to the kiln.");
	expect(screen.getByText("Starting at 20 °C")).toBeDefined();
	expect(
		kiln.requests.filter((request) => request === "GET /kiln/state")
	).toHaveLength(1);
});

test.each([
	{ running: true, temperature: 900, label: "Assuming 20 °C" },
	{ running: false, temperature: 200, label: "Assuming 20 °C" },
	{ running: false, temperature: 50, label: "Starting at 50 °C" },
])(
	"previews from $label when the kiln reads $temperature °C, running $running",
	async ({ running, temperature, label }) => {
		const kiln = fakeKiln([bisque]);
		kiln.running = running;
		kiln.temperature = temperature;
		const { client } = await openSchedule();
		await waitFor(() =>
			expect(
				client.getQueryCache().findAll({ queryKey: ["page-reading"] })[0]?.state
					.status
			).toBe("success")
		);
		expect(screen.getByText(label)).toBeDefined();
	}
);
