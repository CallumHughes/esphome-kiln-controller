import { expect, test } from "../fixtures";

const STATUS_ROUTE = /#\/status$/u;

test("starts a schedule, shows its progress and cancels it", async ({
	page,
	scheduleEditor,
	statusPage,
}) => {
	test.setTimeout(60_000);

	await test.step("create and start a schedule", async () => {
		await scheduleEditor.goto();
		// Step 0 reaches 50 °C almost at once, then holds 100 min (10 s at
		// SIM_SPEED 600). Step 1's hold outlasts the test.
		await scheduleEditor.create("E2E firing", [
			[9999, 50, 100],
			[9999, 100, 6000],
		]);
		await scheduleEditor.upload();
		await expect(page.getByRole("dialog")).toBeHidden();
	});

	await test.step("Status shows the running schedule", async () => {
		await statusPage.open();
		await expect(page).toHaveURL(STATUS_ROUTE);
		// Status polls every 5 s, so it may first show the state from before.
		await expect(page.getByText("0 of 2 steps completed")).toBeVisible({
			timeout: 10_000,
		});
		await expect(page.getByText("E2E firing", { exact: true })).toBeVisible();
	});

	await test.step("progress moves to the next step", async () => {
		// the hold plus up to two 5 s polls
		await expect(page.getByText("1 of 2 steps completed")).toBeVisible({
			timeout: 30_000,
		});
	});

	await test.step("cancel returns the kiln to idle", async () => {
		await statusPage.stop();
		await expect(page.getByText("No schedule running")).toBeVisible({
			timeout: 10_000,
		});
	});
});
