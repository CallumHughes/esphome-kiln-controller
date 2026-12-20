// Runs in the kiln-unreachable project, whose preview proxies to nothing.
import { expect, test } from "./fixtures";

test("Status says when it can't reach the kiln and keeps retrying", async ({
	page,
	statusPage,
}) => {
	await statusPage.goto();
	await expect(page.getByRole("status")).toHaveText("Disconnected");
	await expect(page.getByText("Could not reach the kiln.")).toBeVisible();
	await expect(page.getByText("Retrying automatically.")).toBeVisible();
	// The next poll fails too, and the page still says so.
	await page.waitForResponse("**/kiln/state", { timeout: 15_000 });
	await expect(page.getByRole("status")).toHaveText("Disconnected");
});

test("Status offers Stop with a warning when it can't reach the kiln", async ({
	page,
	statusPage,
}) => {
	await statusPage.goto();
	await expect(page.getByRole("status")).toHaveText("Disconnected");
	// The page has no reading, so the kiln may be firing: Stop stays, but says
	// the request may not arrive.
	await expect(page.getByText("Firing status unknown")).toBeVisible();
	const stop = page.getByRole("button", { name: "Stop firing" });
	await expect(stop).toBeEnabled();
	await expect(stop).toHaveAccessibleDescription(
		"The kiln isn't responding, so a stop request may not reach it. It's sent once and not retried."
	);
	await stop.click();
	const dialog = page.getByRole("alertdialog");
	await dialog.getByRole("button", { name: "Stop firing" }).click();
	// The preview's proxy answers 502, so the dialog reports that, not success.
	await expect(dialog.getByRole("alert")).toBeVisible();
	await expect(dialog).toBeVisible();
});

test("Schedules says when it can't load the library and can retry", async ({
	page,
}) => {
	await page.goto("/#/");
	await expect(page.getByText("Could not load saved schedules.")).toBeVisible();
	const retry = page.getByRole("button", { name: "Retry" });
	const request = page.waitForRequest("**/kiln/schedules");
	await retry.click();
	await request;
	await expect(page.getByText("Could not load saved schedules.")).toBeVisible();
	await expect(retry).toBeEnabled();
});
