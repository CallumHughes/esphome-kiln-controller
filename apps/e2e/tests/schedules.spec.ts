import { LIBRARY_LIMITS } from "@esphome-kiln-controller/contract";
import type { Locator } from "@playwright/test";
import { expect, test } from "./fixtures";

// The scheduleLibrary fixture empties the library before and after each test.
const SHARED = /Shared glaze/u;

test("creates, renames, duplicates and deletes saved schedules", async ({
	page,
	scheduleLibrary: _library,
}) => {
	await page.goto("/#/");
	await expect(page.getByText("No saved schedules")).toBeVisible();

	await page.getByRole("link", { name: "Create schedule" }).click();
	const create = page.getByRole("form", { name: "Schedule" });
	await create.getByRole("button", { name: "Save schedule" }).click();
	await expect(create.getByText("Enter a name.")).toBeVisible();
	await create.getByLabel("Schedule name").fill("Bisque");
	await create.getByLabel("Step 1 Ramp (°C/h)").fill("100");
	await create.getByLabel("Step 1 Target (°C)").fill("950");
	await create.getByLabel("Step 1 Hold (min)").fill("15");
	await create.getByRole("button", { name: "Save schedule" }).click();
	await expect(
		page.getByRole("heading", { name: "Bisque", level: 1 })
	).toBeVisible();
	await expect(create.getByLabel("Step 1 Target (°C)")).toHaveValue("950");

	// The schedule's page is its form, so renaming is editing the name.
	await create.getByLabel("Schedule name").fill("Bisque 04");
	await create.getByRole("button", { name: "Save changes" }).click();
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
	await expect(create.getByLabel("Step 1 Hold (min)")).toHaveValue("15");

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
	await page.getByRole("link", { name: "Create schedule" }).click();
	await create.getByLabel("Schedule name").fill("Bisque 04");
	await create.getByRole("button", { name: "Save schedule" }).click();
	await expect(
		create.getByText("A schedule with this name already exists.")
	).toBeVisible();
	await create.getByRole("link", { name: "Cancel" }).click();
	await page.getByRole("button", { name: "Discard changes" }).click();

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

test("deleting from the end of a long list shows and focuses the heading", async ({
	page,
	request,
	scheduleLibrary: _library,
}) => {
	const names = Array.from(
		{ length: LIBRARY_LIMITS.schedules },
		(_, index) => `Schedule ${index + 1}`
	);
	for (const name of names) {
		// biome-ignore lint/performance/noAwaitInLoops: the kiln answers one request at a time
		const response = await request.post("/kiln/schedules", {
			data: { name, schedule: [[100, 950, 15]] },
		});
		expect(response.ok()).toBe(true);
	}
	await page.goto("/#/");
	const rows = page
		.getByRole("list", { name: "Saved schedules" })
		.getByRole("listitem");
	await expect(rows).toHaveCount(names.length);
	const heading = page.getByRole("heading", { name: "Schedules", level: 1 });
	const actions = rows.last().getByRole("button");
	await actions.scrollIntoViewIfNeeded();
	await expect(heading).not.toBeInViewport();

	await actions.click();
	await page.getByRole("menuitem", { name: "Delete" }).click();
	await page.getByRole("button", { name: "Delete schedule" }).click();
	await expect(rows).toHaveCount(names.length - 1);
	await expect(heading).toBeFocused();
	await expect(heading).toBeInViewport();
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
	const dialog = page.getByRole("dialog");
	await page.getByRole("button", { name: `More actions for ${name}` }).click();
	await page.getByRole("menuitem", { name: "Rename" }).click();
	await expectDialogFits(dialog);
	await dialog.getByRole("button", { name: "Cancel" }).click();
	await page.getByRole("link", { name }).click();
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
	await page.getByRole("link", { name: "Create schedule" }).click();
	const create = page.getByRole("form", { name: "Schedule" });
	await create.getByLabel("Schedule name").fill("Shared glaze");
	await create.getByLabel("Step 1 Ramp (°C/h)").fill("200");
	await create.getByLabel("Step 1 Target (°C)").fill("1220");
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
		await expect(second.getByLabel("Step 1 Target (°C)")).toHaveValue("1220");
	} finally {
		await other.close();
	}
});

test("previews CSV locally and saves only the reviewed steps", async ({
	page,
	scheduleLibrary: _library,
}) => {
	const writes: string[] = [];
	page.on("request", (request) => {
		if (request.method() === "POST") {
			writes.push(new URL(request.url()).pathname);
		}
	});
	await page.goto("/#/new");
	await page.getByLabel("Schedule name").fill("Imported");
	await page.getByLabel("Step 1 Ramp (°C/h)").fill("10");
	await page.getByRole("button", { name: "Import CSV" }).click();
	await page.getByLabel("CSV text").fill("200,900,0");
	await page.getByRole("button", { name: "Import steps" }).click();
	await expect(page.getByLabel("Step 1 Ramp (°C/h)")).toHaveValue("200");
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await page.getByRole("button", { name: "Import CSV" }).click();
	const dialog = page.getByRole("dialog", { name: "Import CSV" });
	await expectDialogFits(dialog);
	const csv = dialog.getByLabel("CSV text");
	await csv.fill("100,600");
	await dialog.getByRole("button", { name: "Import steps" }).click();
	await expect(dialog.getByRole("alert")).toContainText("Row 1");
	const chooser = page.waitForEvent("filechooser");
	await dialog.getByRole("button", { name: "Upload CSV file" }).click();
	await (await chooser).setFiles({
		name: "steps.csv",
		mimeType: "text/csv",
		buffer: Buffer.from("ramp,target,hold\n100,600,0\n150,950,15"),
	});
	await expect(csv).toHaveValue("ramp,target,hold\n100,600,0\n150,950,15");
	await dialog.getByRole("button", { name: "Import steps" }).click();
	const target = page.getByLabel("Step 2 Target (°C)");
	await expect(target).toHaveValue("950");
	await expect(
		page.getByRole("heading", { name: "Steps", level: 2 })
	).toBeFocused();
	await expect(
		page.getByText("Imported 2 steps. Review before saving.")
	).toBeAttached();
	await target.fill("975");
	expect(writes).toEqual([]);
	await page.getByRole("button", { name: "Save schedule" }).click();
	const heading = page.getByRole("heading", { name: "Imported", level: 1 });
	await expect(heading).toBeVisible();
	await page.reload();
	await expect(heading).toBeVisible();
	await expect(target).toHaveValue("975");
	await expect(page.getByLabel("Step 1 Ramp (°C/h)")).toHaveValue("100");
	expect(writes).toEqual(["/kiln/schedules"]);
});
