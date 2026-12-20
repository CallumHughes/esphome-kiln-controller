import type { ScheduleStep } from "@esphome-kiln-controller/contract";
import {
	ERROR_REASONS,
	KilnState,
	SavedSchedule,
} from "@esphome-kiln-controller/contract";
import type { APIRequestContext, Page } from "@playwright/test";
import { SIMULATOR_URL } from "../servers";
import { expect, scheduleLibrary, test } from "./fixtures";
import { resetKiln } from "./reset-kiln";

// Starting and stopping firings against the simulator. Each test starts and
// ends with the kiln idle and the library empty.

const UNCONFIRMED_START = /Could not confirm whether the firing started/u;
const NO_READING = /no temperature reading/u;

const bisque: ScheduleStep[] = [
	[100, 600, 0],
	[150, 950, 15],
];
const glaze: ScheduleStep[] = [[200, 1000, 10]];

async function resetLibrary({ request }: { request: APIRequestContext }) {
	await resetKiln({ request });
	await scheduleLibrary(request).clear();
}

async function save(
	request: APIRequestContext,
	name: string,
	schedule: ScheduleStep[]
) {
	const response = await request.post(`${SIMULATOR_URL}/kiln/schedules`, {
		data: { name, schedule },
	});
	expect(response.ok()).toBe(true);
	return SavedSchedule.parse(await response.json()).id;
}

async function kilnState(request: APIRequestContext) {
	const response = await request.get(`${SIMULATOR_URL}/kiln/state`);
	return KilnState.parse(await response.json());
}

async function openStart(page: Page, id: string, name: string) {
	await page.goto(`/#/schedules/${encodeURIComponent(id)}`);
	await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
	await page.getByRole("button", { name: "Start firing" }).click();
	return page.getByRole("alertdialog");
}

test.beforeEach(resetLibrary);
test.afterEach(resetLibrary);

test("starts a saved schedule after confirmation, then stops it from Status", async ({
	page,
	request,
}) => {
	const id = await save(request, "Bisque", bisque);
	const dialog = await openStart(page, id, "Bisque");
	await expect(
		dialog.getByRole("heading", { name: "Start “Bisque”?" })
	).toBeVisible();
	await dialog.getByRole("button", { name: "Start firing" }).click();

	await expect(
		page.getByRole("heading", { name: "Status", level: 1 })
	).toBeVisible();
	await expect(page.getByText("Step 1 of 2")).toBeVisible();
	expect((await kilnState(request)).schedule.name).toBe("Bisque");

	// Dismissing the stop leaves the firing running.
	await page.getByRole("button", { name: "Stop firing" }).click();
	const stop = page.getByRole("alertdialog");
	await stop.getByRole("button", { name: "Keep firing" }).click();
	await expect(stop).toHaveCount(0);
	expect((await kilnState(request)).running).toBe(true);

	await page.getByRole("button", { name: "Stop firing" }).click();
	await stop.getByRole("button", { name: "Stop firing" }).click();
	await expect(page.getByText("Cancelled", { exact: true })).toBeVisible();
	await expect(
		page.getByRole("heading", { name: "Ready to open" })
	).toBeVisible({ timeout: 12_000 });
	await expect(
		page.getByRole("heading", { name: "Last firing" })
	).toBeVisible();
	expect((await kilnState(request)).running).toBe(false);
});

test("dismissing the start leaves the kiln idle", async ({ page, request }) => {
	const id = await save(request, "Bisque", bisque);
	const dialog = await openStart(page, id, "Bisque");
	await expect(
		dialog.getByRole("button", { name: "Start firing" })
	).toBeEnabled();
	await dialog.getByRole("button", { name: "Don't start" }).click();
	await expect(dialog).toHaveCount(0);
	expect((await kilnState(request)).running).toBe(false);
});

test("a running firing must be stopped before another starts", async ({
	page,
	request,
}) => {
	const id = await save(request, "Glaze", glaze);
	const started = await request.post(`${SIMULATOR_URL}/kiln/schedule`, {
		data: { name: "Bisque", schedule: bisque },
	});
	expect(started.ok()).toBe(true);

	const dialog = await openStart(page, id, "Glaze");
	await expect(
		dialog.getByRole("heading", { name: "The kiln is already firing" })
	).toBeVisible();
	await expect(dialog.getByText("“Bisque” is firing")).toBeVisible();
	await dialog.getByRole("button", { name: "Keep firing" }).click();
	await expect(dialog).toHaveCount(0);
	expect((await kilnState(request)).schedule.name).toBe("Bisque");

	await page.getByRole("button", { name: "Start firing" }).click();
	const posts: string[] = [];
	page.on("request", (sent) => {
		if (sent.method() === "POST") {
			posts.push(new URL(sent.url()).pathname);
		}
	});
	// Even if the kiln answers before the second click, it can't start Glaze.
	await dialog
		.getByRole("button", { name: "Stop firing" })
		.dblclick({ delay: 150 });
	await expect(dialog).toHaveCount(0);
	expect(posts).toEqual(["/kiln/schedule/cancel"]);
	expect((await kilnState(request)).running).toBe(false);
	await page.getByRole("button", { name: "Start firing" }).click();
	await expect(
		dialog.getByRole("heading", { name: "Start “Glaze”?" })
	).toBeVisible();
	await dialog.getByRole("button", { name: "Start firing" }).click();

	await expect(
		page.getByRole("heading", { name: "Status", level: 1 })
	).toBeVisible();
	await expect(page.getByText("Step 1 of 1")).toBeVisible();
	expect((await kilnState(request)).schedule.name).toBe("Glaze");
});

test("Back during a start preserves the acknowledgement and during a stop preserves the warning", async ({
	page,
	request,
}) => {
	const id = await save(request, "Bisque", bisque);
	await page.goto("/#/");
	await page.getByRole("link", { name: "Bisque" }).click();
	await page.getByRole("button", { name: "Start firing" }).click();
	const dialog = page.getByRole("alertdialog");
	const start = Promise.withResolvers<void>();
	await page.route("**/kiln/schedule", async (route) => {
		await start.promise;
		await route.continue();
	});
	await dialog.getByRole("button", { name: "Start firing" }).click();
	await expect(dialog.getByText("Starting…")).toBeVisible();
	await page.goBack();
	await expect(page).toHaveURL(`/#/schedules/${id}`);
	start.resolve();
	await expect(page.getByText("Step 1 of 2")).toBeVisible();

	const stop = Promise.withResolvers<void>();
	await page.route("**/kiln/schedule/cancel", async (route) => {
		await stop.promise;
		await route.fulfill({
			status: 200,
			contentType: "text/html",
			body: "<html></html>",
		});
	});
	await page.getByRole("button", { name: "Stop firing" }).click();
	await dialog.getByRole("button", { name: "Stop firing" }).click();
	await expect(dialog.getByText("Stopping…")).toBeVisible();
	await page.goBack();
	await expect(page).toHaveURL("/#/status");
	stop.resolve();
	await expect(
		dialog.getByText("Could not confirm the kiln stopped.", { exact: false })
	).toBeVisible();
	expect((await kilnState(request)).running).toBe(true);
});

test("shows an unconfirmed start and the kiln's refusal without retrying", async ({
	page,
	request,
}) => {
	const id = await save(request, "Bisque", bisque);
	let starts = 0;
	await page.route("**/kiln/schedule", (route) => {
		starts += 1;
		return starts === 1
			? route.abort("timedout")
			: route.fulfill({
					status: 409,
					json: { status: "error", reason: ERROR_REASONS.sensorNotReady },
				});
	});
	const dialog = await openStart(page, id, "Bisque");
	const start = dialog.getByRole("button", { name: "Start firing" });
	await start.click();
	await expect(dialog.getByText(UNCONFIRMED_START)).toBeVisible();
	expect(starts).toBe(1);

	await start.click();
	await expect(dialog.getByText(NO_READING)).toBeVisible();
	expect(starts).toBe(2);
	expect((await kilnState(request)).running).toBe(false);
});
