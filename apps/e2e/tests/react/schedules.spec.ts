import { LIBRARY_LIMITS } from "@esphome-kiln-controller/contract";
import type { Locator } from "@playwright/test";
import { expect, test } from "../fixtures";

// The scheduleLibrary fixture empties the library before and after each test.
const SHARED = /Shared glaze/u;

test("creates, renames, duplicates and deletes saved schedules", async ({
	page,
	scheduleLibrary: _library,
}) => {
	await page.goto("/#/");
	await expect(page.getByText("No saved schedules")).toBeVisible();

	await page.getByRole("button", { name: "Create schedule" }).click();
	const create = page.getByRole("dialog", { name: "Create schedule" });
	await create.getByRole("button", { name: "Save schedule" }).click();
	await expect(create.getByText("Enter a name.")).toBeVisible();
	await create.getByLabel("Name").fill("Bisque");
	await create.getByLabel("Ramp (°C/h)").fill("100");
	await create.getByLabel("Target (°C)").fill("950");
	await create.getByLabel("Hold (min)").fill("15");
	await create.getByRole("button", { name: "Save schedule" }).click();
	await expect(
		page.getByRole("heading", { name: "Bisque", level: 1 })
	).toBeVisible();
	await expect(page.getByText("Target 950 °C")).toBeVisible();

	await page.getByRole("button", { name: "Rename" }).click();
	const rename = page.getByRole("dialog", { name: "Rename schedule" });
	await rename.getByLabel("Name").fill("Bisque 04");
	await rename.getByRole("button", { name: "Rename" }).click();
	await expect(
		page.getByRole("heading", { name: "Bisque 04", level: 1 })
	).toBeVisible();

	await page.getByRole("button", { name: "Duplicate" }).click();
	const duplicate = page.getByRole("dialog", { name: "Duplicate schedule" });
	await expect(duplicate.getByLabel("Name of copy")).toHaveValue(
		"Bisque 04 copy"
	);
	await duplicate.getByRole("button", { name: "Duplicate" }).click();
	await expect(
		page.getByRole("heading", { name: "Bisque 04 copy", level: 1 })
	).toBeVisible();
	await expect(page.getByText("Hold 15 min")).toBeVisible();

	// Going back from the copy must not retarget its confirmation to the original.
	await page.getByRole("button", { name: "Delete" }).click();
	await expect(page.getByRole("alertdialog")).toBeVisible();
	await page.goBack();
	await expect(page.getByRole("alertdialog")).toHaveCount(0);
	await expect(
		page.getByRole("heading", { name: "Bisque 04", level: 1, exact: true })
	).toBeVisible();

	await page.getByRole("link", { name: "All schedules" }).click();
	const list = page.getByRole("list", { name: "Saved schedules" });
	await expect(list.getByRole("listitem")).toHaveCount(2);

	// A name in use is refused before saving.
	await page.getByRole("button", { name: "Create schedule" }).click();
	await create.getByLabel("Name").fill("Bisque 04");
	await create.getByRole("button", { name: "Save schedule" }).click();
	await expect(
		create.getByText("A schedule with this name already exists.")
	).toBeVisible();
	await create.getByRole("button", { name: "Cancel" }).click();

	const remove = async () => {
		await page
			.getByRole("button", { name: "More actions for Bisque 04 copy" })
			.click();
		await page.getByRole("menuitem", { name: "Delete" }).click();
		return page.getByRole("alertdialog", { name: "Delete “Bisque 04 copy”?" });
	};
	await (await remove()).getByRole("button", { name: "Cancel" }).click();
	await expect(list.getByRole("listitem")).toHaveCount(2);
	await (await remove())
		.getByRole("button", { name: "Delete schedule" })
		.click();
	await expect(list.getByRole("listitem")).toHaveCount(1);
	await expect(list.getByText("Bisque 04", { exact: true })).toBeVisible();

	expect(
		await page.evaluate(
			() => document.documentElement.scrollWidth <= window.innerWidth
		)
	).toBe(true);
});

async function expectDialogFits(dialog: Locator) {
	await expect(dialog).toBeVisible();
	expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
		true
	);
	await expect(dialog.getByRole("button", { name: "Cancel" })).toBeInViewport({
		ratio: 1,
	});
}

test("long unbroken names fit in each schedule dialog", async ({
	page,
	request,
	scheduleLibrary: _library,
}) => {
	const name = "W".repeat(LIBRARY_LIMITS.nameBytes);
	const response = await request.post("/kiln/schedules", {
		data: { name, schedule: [[100, 950, 15]] },
	});
	expect(response.ok()).toBe(true);
	await page.goto("/#/");
	await page.getByRole("link", { name }).click();
	const dialog = page.getByRole("dialog");
	await page.getByRole("button", { name: "Rename" }).click();
	await expectDialogFits(dialog);
	await dialog.getByRole("button", { name: "Cancel" }).click();
	await page.getByRole("button", { name: "Duplicate" }).click();
	await expectDialogFits(dialog);
	await dialog.getByRole("button", { name: "Cancel" }).click();
	await page.getByRole("button", { name: "Delete" }).click();
	await expectDialogFits(page.getByRole("alertdialog"));
});

test("saved schedules survive clearing browser data and appear in another browser", async ({
	page,
	browser,
	baseURL,
	scheduleLibrary: _library,
}) => {
	await page.goto("/#/");
	await page.getByRole("button", { name: "Create schedule" }).click();
	const create = page.getByRole("dialog", { name: "Create schedule" });
	await create.getByLabel("Name").fill("Shared glaze");
	await create.getByLabel("Ramp (°C/h)").fill("200");
	await create.getByLabel("Target (°C)").fill("1220");
	await create.getByRole("button", { name: "Save schedule" }).click();
	await expect(
		page.getByRole("heading", { name: "Shared glaze", level: 1 })
	).toBeVisible();

	await page.context().clearCookies();
	await page.evaluate(() => {
		localStorage.clear();
		sessionStorage.clear();
	});
	await page.goto("/#/");
	await page.reload();
	await expect(page.getByRole("link", { name: SHARED })).toBeVisible();

	const other = await browser.newContext({ baseURL });
	try {
		const second = await other.newPage();
		await second.goto("/#/");
		await second.getByRole("link", { name: SHARED }).click();
		await expect(second.getByText("Target 1220 °C")).toBeVisible();
	} finally {
		await other.close();
	}
});
