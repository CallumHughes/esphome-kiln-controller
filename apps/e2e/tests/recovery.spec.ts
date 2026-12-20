import type { ScheduleStep } from "@esphome-kiln-controller/contract";
import {
	ERROR_REASONS,
	KilnState,
	SavedSchedule,
} from "@esphome-kiln-controller/contract";
import type { APIRequestContext, Page } from "@playwright/test";
import { SIMULATOR_URL } from "../servers";
import { expect, scheduleLibrary, test } from "./fixtures";
import { powerCut } from "./power-cut";
import { resetKiln } from "./reset-kiln";

// A firing interrupted by a power cut (#55): reviewed on Status, refused as a
// start until it's resumed or discarded. Each test starts and ends with the
// kiln idle, nothing awaiting review and the library empty.

// Status polls every 5 s.
const POLL = { timeout: 15_000 };
const ALREADY_RESUMED = /already been resumed as many times/u;
const DURATION = /^(?:\d+h )?\d+[ms]$/u;

const bisque: ScheduleStep[] = [
	[100, 600, 0],
	[150, 950, 15],
];

async function resetLibrary({ request }: { request: APIRequestContext }) {
	await resetKiln({ request });
	await scheduleLibrary(request).clear();
}

async function save(request: APIRequestContext) {
	const response = await request.post(`${SIMULATOR_URL}/kiln/schedules`, {
		data: { name: "Bisque", schedule: bisque },
	});
	expect(response.ok()).toBe(true);
	return SavedSchedule.parse(await response.json()).id;
}

async function kilnState(request: APIRequestContext) {
	const response = await request.get(`${SIMULATOR_URL}/kiln/state`);
	return KilnState.parse(await response.json());
}

async function startFromPage(page: Page, id: string) {
	await page.goto(`/#/schedules/${encodeURIComponent(id)}`);
	await page.getByRole("button", { name: "Start firing" }).click();
	await page
		.getByRole("alertdialog")
		.getByRole("button", { name: "Start firing" })
		.click();
	await expect(page.getByText("Step 1 of 2", { exact: true })).toBeVisible();
}

test.beforeEach(resetLibrary);
test.afterEach(resetLibrary);

test("an interrupted firing is reviewed, resumed, interrupted again and discarded", async ({
	page,
	request,
}) => {
	const id = await save(request);
	await startFromPage(page, id);

	// No outage, so the review stays well within max_outage.
	await powerCut(request, { outage_seconds: 0 });
	const card = page.getByRole("heading", { name: "Interrupted firing" });
	await expect(card).toBeVisible(POLL);
	await expect(page.getByText("No schedule running")).toHaveCount(0);
	await expect(page.getByRole("heading", { name: "Bisque" })).toBeVisible();
	await expect(page.getByText("Step 1 of 2, ramping")).toBeVisible();
	await expect(
		page.getByText("The power was cut or switched off.")
	).toBeVisible();
	await expect(
		page.getByRole("definition").filter({ hasText: DURATION })
	).toBeVisible();

	// The kiln refuses a start, and the schedule's page says why.
	const refused = await request.post(`${SIMULATOR_URL}/kiln/schedule`, {
		data: { name: "Bisque", schedule: bisque },
	});
	expect(refused.status()).toBe(409);
	expect((await refused.json()).reason).toBe(ERROR_REASONS.recoveryPending);
	await page.goto(`/#/schedules/${encodeURIComponent(id)}`);
	await expect(
		page.getByText("An interrupted firing is awaiting review.")
	).toBeVisible();
	await expect(
		page.getByRole("button", { name: "Start firing" })
	).toBeDisabled();
	await page.getByRole("link", { name: "Review it on Status" }).click();
	await expect(card).toBeVisible();

	await page.getByRole("button", { name: "Resume firing" }).click();
	const dialog = page.getByRole("alertdialog");
	await expect(
		dialog.getByText(
			"The firing resumes at step 1 of 2 and the heater switches on."
		)
	).toBeVisible();
	await dialog.getByRole("button", { name: "Resume firing" }).click();
	await expect(page.getByText("Step 1 of 2", { exact: true })).toBeVisible(
		POLL
	);
	await expect(
		page.getByRole("heading", { name: "Status", level: 1 })
	).toBeFocused();
	const resumed = await kilnState(request);
	expect(resumed.running).toBe(true);
	expect(resumed.recovery).toBeNull();

	// The kiln allows one resume per firing by default.
	await powerCut(request, { outage_seconds: 0 });
	await expect(card).toBeVisible(POLL);
	await expect(page.getByText(ALREADY_RESUMED)).toBeVisible();
	await expect(
		page.getByRole("button", { name: "Resume firing" })
	).toBeDisabled();
	expect((await kilnState(request)).recovery?.reasons).toEqual([
		"repeated_resets",
	]);

	await page.getByRole("button", { name: "Discard" }).click();
	await dialog.getByRole("button", { name: "Discard firing" }).click();
	await expect(page.getByText("No schedule running")).toBeVisible();
	await expect(
		page.getByRole("heading", { name: "Status", level: 1 })
	).toBeFocused();
	expect((await kilnState(request)).recovery).toBeNull();

	await startFromPage(page, id);
	expect((await kilnState(request)).schedule.name).toBe("Bisque");
});
