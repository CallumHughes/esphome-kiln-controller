// Runs in the kiln-unreachable project, whose UI proxies to nothing.
import { expect, test } from "../fixtures";

test("Status says when it can't reach the kiln", async ({
	page,
	statusPage,
}) => {
	await statusPage.goto();
	await expect(page.getByText("Connection error")).toBeVisible();
	await expect(page.getByText("Could not reach the kiln")).toBeVisible();
});
