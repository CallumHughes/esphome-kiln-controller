// Runs in the kiln-unreachable project, whose preview proxies to nothing.
import { expect, test } from "../fixtures";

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
