import empty from "@esphome-kiln-controller/contract/fixtures/schedule-error/empty-schedule.json";
import holdNegative from "@esphome-kiln-controller/contract/fixtures/schedule-error/hold-negative.json";
import rampZero from "@esphome-kiln-controller/contract/fixtures/schedule-error/ramp-zero.json";
import targetTooHigh from "@esphome-kiln-controller/contract/fixtures/schedule-error/target-too-high.json";
import bisque from "@esphome-kiln-controller/contract/fixtures/schedule-request/bisque.json";
import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { get } from "svelte/store";
import { beforeEach, expect, test, vi } from "vitest";
import type { Schedule } from "../lib/stores";
import { stored_schedules } from "../lib/stores";
import Schedules from "./schedule-editor.svelte";

vi.mock("../lib/u-plot.svelte", () => ({ default: vi.fn() }));

const upload = vi.fn<typeof fetch>();

beforeEach(() => {
	stored_schedules.set({});
	vi.stubGlobal("fetch", upload.mockReset());
});

function button(name: string) {
	return screen.getByRole("button", { name });
}

test("persists edited steps and removes only the selected step", async () => {
	const user = userEvent.setup();
	render(Schedules);
	await user.click(button("Create schedule"));
	await user.type(screen.getByPlaceholderText("Schedule name"), "Test");
	await user.click(button("Save schedule name"));
	await user.click(button("New step"));
	const inputs = screen.getAllByRole("spinbutton");
	expect(inputs).toHaveLength(6);
	const setValue = async (input: HTMLElement, value: string) => {
		await user.clear(input);
		await user.type(input, value);
	};
	await setValue(inputs[3], "150");
	await setValue(inputs[4], "700");
	await setValue(inputs[5], "30");
	expect(JSON.parse(localStorage.schedules)).toEqual({
		Test: [
			[0, 0, 0],
			[150, 700, 30],
		],
	});
	await user.click(button("Delete step 0"));
	expect(
		screen
			.getAllByRole<HTMLInputElement>("spinbutton")
			.map((input) => input.valueAsNumber)
	).toEqual([150, 700, 30]);
	// Recreate the store as on a page reload, without clearing localStorage.
	vi.resetModules();
	const reloaded = await import("../lib/stores");
	expect(get(reloaded.stored_schedules)).toEqual({ Test: [[150, 700, 30]] });
});

async function openUpload({ name, schedule }: typeof bisque) {
	const user = userEvent.setup();
	stored_schedules.set({ [name]: structuredClone(schedule) as Schedule });
	render(Schedules);
	await user.selectOptions(screen.getByRole("combobox"), name);
	await user.click(button("Upload schedule"));
	return user;
}

test("posts the selected schedule as JSON only after confirmation", async () => {
	upload.mockResolvedValueOnce(Response.json({ status: "ok" }));
	const user = await openUpload(bisque);
	expect(upload).not.toHaveBeenCalled();
	await user.click(button("Confirm"));
	expect(upload).toHaveBeenCalledTimes(1);
	const [url, options] = upload.mock.calls[0];
	expect(url).toBe("/kiln/schedule");
	expect(options?.method).toBe("POST");
	expect(options?.headers).toEqual({ "Content-Type": "application/json" });
	expect(JSON.parse(String(options?.body))).toEqual(bisque);
});

test("does not post a cancelled upload", async () => {
	const user = await openUpload(bisque);
	await user.click(button("Cancel"));
	expect(upload).not.toHaveBeenCalled();
});

test("keeps a pending upload in its own dialog until the kiln responds", async () => {
	const pending = Promise.withResolvers<Response>();
	upload.mockReturnValueOnce(pending.promise);
	const user = await openUpload(rampZero.request);
	await user.dblClick(button("Confirm"));
	await user.keyboard("{Escape}");
	await user.click(screen.getByRole("dialog"));
	expect(upload).toHaveBeenCalledTimes(1);
	expect(screen.getByRole("status").textContent).toContain(
		rampZero.request.name
	);
	expect(
		screen.getByRole("link", { name: "View Status" }).getAttribute("href")
	).toBe("#/status");
	expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
	expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
	expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
	expect(button("Upload schedule").hasAttribute("disabled")).toBe(true);

	pending.resolve(Response.json(rampZero.response, { status: 500 }));
	expect((await screen.findByRole("alert")).textContent).toBe(
		rampZero.response.reason
	);
	await user.click(screen.getByText("Close"));
	await user.click(button("Upload schedule"));
	expect(screen.queryByRole("alert")).toBeNull();
	expect(button("Confirm")).toBeTruthy();
});

test("blocks a second upload after leaving and returning to the editor", async () => {
	const pending = Promise.withResolvers<Response>();
	upload.mockReturnValueOnce(pending.promise);
	const user = userEvent.setup();
	stored_schedules.set({ First: [[80, 600, 0]], Second: [[90, 700, 5]] });
	const editor = render(Schedules);
	await user.selectOptions(screen.getByRole("combobox"), "First");
	await user.click(button("Upload schedule"));
	await user.click(button("Confirm"));
	editor.unmount();

	render(Schedules);
	await user.selectOptions(screen.getByRole("combobox"), "Second");
	await user.click(button("Upload schedule"));
	expect(screen.queryByRole("dialog")).toBeNull();
	pending.resolve(Response.json({ status: "ok" }));
	await waitFor(() =>
		expect(button("Upload schedule").hasAttribute("disabled")).toBe(false)
	);
	await user.click(button("Upload schedule"));
	expect(screen.getByRole("dialog").textContent).toContain("Second");
	expect(upload).toHaveBeenCalledTimes(1);
});

test("times out a stalled upload without retrying the start command", async () => {
	upload.mockImplementationOnce(
		(_url, init) =>
			new Promise((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () =>
					reject(init.signal?.reason)
				);
			})
	);
	await openUpload(bisque);
	vi.useFakeTimers();
	try {
		await fireEvent.click(button("Confirm"));
		await vi.advanceTimersByTimeAsync(10_000);
		expect(screen.getByRole("alert").textContent).toContain(
			"Check Status before retrying"
		);
		expect(button("Upload schedule").hasAttribute("disabled")).toBe(false);
		expect(upload).toHaveBeenCalledTimes(1);
	} finally {
		vi.useRealTimers();
	}
});

test.each([rampZero, targetTooHigh, holdNegative, empty])(
	"shows the kiln's validation message: $response.reason",
	async ({ request, response }) => {
		upload.mockResolvedValueOnce(Response.json(response, { status: 500 }));
		const user = await openUpload(request);
		await user.click(button("Confirm"));
		expect((await screen.findByRole("alert")).textContent).toBe(
			response.reason
		);
	}
);

test("warns that a lost response does not rule out a running schedule", async () => {
	upload.mockRejectedValueOnce(new TypeError("Failed to fetch"));
	const user = await openUpload(bisque);
	await user.click(button("Confirm"));
	expect((await screen.findByRole("alert")).textContent).toContain(
		"Check Status before retrying"
	);
	expect(upload).toHaveBeenCalledTimes(1);
});
