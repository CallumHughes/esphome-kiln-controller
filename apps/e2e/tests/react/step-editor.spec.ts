import { LIBRARY_ERRORS } from "@esphome-kiln-controller/contract";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../fixtures";

// Runs on desktop and mobile Chromium. The scheduleLibrary fixture empties
// the library before and after each test.

const RAMP = (step: number) => `Step ${step} Ramp (°C/h)`;
const TARGET = (step: number) => `Step ${step} Target (°C)`;
const HOLD = (step: number) => `Step ${step} Hold (min)`;
const SCHEDULE_URL = /#\/schedules\/[^/]+$/u;

async function saveBisque(page: Page) {
	const response = await page.request.post("/kiln/schedules", {
		data: {
			name: "Bisque",
			schedule: [
				[100, 600, 0],
				[150, 950, 15],
			],
		},
	});
	expect(response.ok()).toBe(true);
	return (await response.json()) as { id: string; revision: number };
}

/** A tap on phones, a click with a mouse on desktop. */
function press(target: Locator, isMobile: boolean) {
	return isMobile ? target.tap() : target.click();
}

test("creates, edits, reorders and removes steps", async ({
	page,
	isMobile,
	scheduleLibrary: _library,
}) => {
	await page.goto("/#/");
	await press(page.getByRole("link", { name: "Create schedule" }), isMobile);
	const form = page.getByRole("form", { name: "Schedule" });
	await form.getByLabel("Schedule name").fill("Glaze 6");
	await form.getByLabel(RAMP(1)).fill("100");
	await form.getByLabel(TARGET(1)).fill("600");
	const add = form.getByRole("button", { name: "Add step" });
	await press(add, isMobile);
	await expect(form.getByLabel(RAMP(2))).toBeFocused();
	await form.getByLabel(RAMP(2)).fill("300");
	await form.getByLabel(TARGET(2)).fill("1220");
	await form.getByLabel(HOLD(2)).fill("10");
	await press(add, isMobile);
	await form.getByLabel(TARGET(3)).fill("1000");
	await press(add, isMobile);
	await form.getByLabel(TARGET(4)).fill("900");

	await form.getByLabel(TARGET(1)).fill("650");
	await press(form.getByRole("button", { name: "Move step 3 up" }), isMobile);
	await press(form.getByRole("button", { name: "Remove step 4" }), isMobile);
	await expect(form.getByLabel(TARGET(4))).toHaveCount(0);

	const save = form.getByRole("button", { name: "Save schedule" });
	await expect(save).toBeInViewport({ ratio: 1 });
	await press(save, isMobile);
	await expect(
		page.getByRole("heading", { name: "Glaze 6", level: 1 })
	).toBeVisible();
	await expect(page).toHaveURL(SCHEDULE_URL);

	const steps = page.getByRole("list", { name: "Schedule steps" });
	await expect(steps.getByRole("listitem")).toHaveCount(3);
	const id = decodeURIComponent(page.url().split("/").at(-1) ?? "");
	const saved = await (
		await page.request.get(`/kiln/schedules/${encodeURIComponent(id)}`)
	).json();
	expect(saved.schedule).toEqual([
		[100, 650, 0],
		[300, 1000, 0],
		[300, 1220, 10],
	]);

	// The schedule's page is its form: edit and save in place.
	await expect(form.getByLabel(TARGET(2))).toHaveValue("1000");
	const saveChanges = form.getByRole("button", { name: "Save changes" });
	await expect(saveChanges).toHaveCount(0);
	await form.getByLabel(HOLD(3)).fill("20");
	await press(saveChanges, isMobile);
	await expect(page.getByText("Saved to the kiln.")).toBeVisible();
	await expect(saveChanges).toHaveCount(0);
	await page.reload();
	await expect(form.getByLabel(HOLD(3))).toHaveValue("20");
	expect(
		await page.evaluate(
			() => document.documentElement.scrollWidth <= window.innerWidth
		)
	).toBe(true);
});

test("phone keyboard: numeric keypad, Next key and no overflow", async ({
	page,
	isMobile,
	scheduleLibrary: _library,
}) => {
	// biome-ignore lint/suspicious/noSkippedTests: each project checks its own keyboard.
	test.skip(!isMobile, "Phone-only checks");
	const { id } = await saveBisque(page);
	await page.goto(`/#/schedules/${id}`);
	const form = page.getByRole("form", { name: "Schedule" });
	for (const label of [RAMP(1), TARGET(1), HOLD(2)]) {
		const field = form.getByLabel(label);
		// biome-ignore lint/performance/noAwaitInLoops: assertions on one page run in order.
		await expect(field).toHaveAttribute("inputmode", "numeric");
		await expect(field).toHaveAttribute("enterkeyhint", "next");
		await expect(field).toHaveAttribute("type", "number");
	}
	await expect(form.getByLabel("Schedule name")).toHaveAttribute(
		"enterkeyhint",
		"next"
	);

	// A schedule's page is full-screen, and once there's a change the Save bar
	// stays at the bottom of the screen, wherever the page is scrolled.
	await expect(page.getByRole("navigation", { name: "Main" })).toBeHidden();
	await form.getByLabel(HOLD(2)).fill("20");
	await form.getByLabel(HOLD(2)).blur();
	const save = form.getByRole("button", { name: "Save changes" });
	const cancel = form.getByRole("button", { name: "Discard changes" });
	const height = page.viewportSize()?.height ?? 0;
	const gapBelow = async () => {
		const box = await save.boundingBox();
		return height - ((box?.y ?? 0) + (box?.height ?? 0));
	};
	for (const y of [0, Number.MAX_SAFE_INTEGER]) {
		// biome-ignore lint/performance/noAwaitInLoops: scroll positions are checked in order.
		await page.evaluate((top) => window.scrollTo(0, top), y);
		await expect(save).toBeInViewport({ ratio: 1 });
		await expect(cancel).toBeInViewport({ ratio: 1 });
		expect(await gapBelow()).toBeLessThan(40);
	}
	// Scrolled to the end, the last of the form stays clear of the bar.
	const addBox = await form
		.getByRole("button", { name: "Add step" })
		.boundingBox();
	const saveTop = (await save.boundingBox())?.y ?? 0;
	expect((addBox?.y ?? 0) + (addBox?.height ?? 0)).toBeLessThan(saveTop);

	// Focus alone should never move the bar, even without a soft keyboard.
	await form.getByLabel(RAMP(1)).tap();
	await expect(save).toBeInViewport({ ratio: 1 });
	expect(await gapBelow()).toBeLessThan(40);
	await form.getByLabel(RAMP(1)).blur();

	// Typing on the keypad and pressing Next moves through the values.
	await form.getByLabel(RAMP(1)).fill("");
	await page.keyboard.type("120");
	await page.keyboard.press("Enter");
	await expect(form.getByLabel(TARGET(1))).toBeFocused();
	expect(
		await page.evaluate(
			() => document.documentElement.scrollWidth <= window.innerWidth
		)
	).toBe(true);
});

test("desktop keyboard: add and fill a step without the mouse", async ({
	page,
	isMobile,
	scheduleLibrary: _library,
}) => {
	// biome-ignore lint/suspicious/noSkippedTests: each project checks its own keyboard.
	test.skip(isMobile, "Desktop-only checks");
	const { id } = await saveBisque(page);
	await page.goto(`/#/schedules/${id}`);
	const form = page.getByRole("form", { name: "Schedule" });
	// A schedule's page is full-screen on wider screens too.
	await expect(page.getByRole("navigation", { name: "Main" })).toBeHidden();
	// Tab follows the visual order: a step's buttons, then its values.
	await form.getByLabel(HOLD(1)).focus();
	await page.keyboard.press("Tab");
	await expect(
		form.getByRole("button", { name: "Move step 2 up" })
	).toBeFocused();
	await page.keyboard.press("Tab");
	await expect(
		form.getByRole("button", { name: "Remove step 2" })
	).toBeFocused();
	await page.keyboard.press("Tab");
	await expect(form.getByLabel(RAMP(2))).toBeFocused();
	await form.getByLabel(HOLD(2)).focus();
	await page.keyboard.press("Tab");
	await expect(form.getByRole("button", { name: "Add step" })).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(form.getByLabel(RAMP(3))).toBeFocused();
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.type("80");
	await page.keyboard.press("Tab");
	await page.keyboard.type("1100");
	await page.keyboard.press("Tab");
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.type("30");
	// Enter on the last value submits.
	await page.keyboard.press("Enter");
	await expect(page.getByText("Saved to the kiln.")).toBeVisible();
	await expect(
		page.getByRole("heading", { name: "Bisque", level: 1 })
	).toBeFocused();
	await expect(form.getByLabel(TARGET(3))).toHaveValue("1100");

	// Moving a step keeps focus on the moved step's controls.
	await form.getByRole("button", { name: "Move step 3 up" }).focus();
	await page.keyboard.press("Enter");
	await expect(
		form.getByRole("button", { name: "Move step 2 up" })
	).toBeFocused();
	await expect(form.getByLabel(TARGET(2))).toHaveValue("1100");

	// The arrow keys step a value and stop at the field's limits.
	const ramp = form.getByLabel(RAMP(1));
	await ramp.focus();
	await page.keyboard.press("ArrowUp");
	await expect(ramp).toHaveValue("101");
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("ArrowDown");
	await expect(ramp).toHaveValue("99");
	const target = form.getByLabel(TARGET(1));
	await target.fill("1400");
	await page.keyboard.press("ArrowUp");
	await expect(target).toHaveValue("1400");

	// Scrolling over a focused value scrolls the page instead of changing it.
	await target.hover();
	await page.mouse.wheel(0, 200);
	await expect(target).not.toBeFocused();
	await expect(target).toHaveValue("1400");
});

test("keeps edits after a refused save", async ({
	page,
	isMobile,
	scheduleLibrary: _library,
}) => {
	if (isMobile) {
		await page.setViewportSize({ width: 375, height: 730 });
	}
	const { id, revision } = await saveBisque(page);
	await page.goto(`/#/schedules/${id}`);
	const form = page.getByRole("form", { name: "Schedule" });
	await form.getByLabel(TARGET(2)).fill("1000");
	await form.getByLabel(HOLD(2)).fill("25");
	await form.getByLabel("Schedule name").focus();

	// The kiln starts firing: the library is read-only.
	const write = Promise.withResolvers<void>();
	await page.route(`**/kiln/schedules/${id}`, async (route) => {
		if (route.request().method() !== "POST") {
			await route.fallback();
			return;
		}
		await write.promise;
		await route.fulfill({
			status: 409,
			json: { status: "error", reason: LIBRARY_ERRORS.busy },
		});
	});
	const save = form.getByRole("button", { name: "Save changes" });
	await press(save, isMobile);
	try {
		await expect(form.getByLabel("Schedule name")).toBeDisabled();
		await expect(form.getByLabel(TARGET(2))).toBeDisabled();
		await expect(form.getByRole("button", { name: "Add step" })).toBeDisabled();
		await expect(
			form.getByRole("button", { name: "Move step 2 up" })
		).toBeDisabled();
		await expect(
			form.getByRole("button", { name: "Remove step 2" })
		).toBeDisabled();
		await expect(page.getByRole("button", { name: "Delete" })).toBeDisabled();
		await press(page.getByRole("link", { name: "All schedules" }), isMobile);
		await expect(page.getByRole("alertdialog")).toHaveCount(0);
		await expect(page).toHaveURL(SCHEDULE_URL);
	} finally {
		write.resolve();
	}
	await expect(form.getByText("The kiln is firing or heating")).toBeInViewport({
		ratio: 1,
	});
	await expect(form.getByLabel("Schedule name")).toBeEnabled();
	await expect(form.getByLabel(TARGET(2))).toHaveValue("1000");
	await expect(form.getByLabel(HOLD(2))).toHaveValue("25");
	await page.unrouteAll();

	// Meanwhile another browser saves a new revision.
	const other = await page.request.post(`/kiln/schedules/${id}`, {
		data: { revision, name: "Bisque", schedule: [[200, 1000, 30]] },
	});
	expect(other.ok()).toBe(true);
	await press(save, isMobile);
	await expect(
		form.getByText("This schedule was changed in another browser.")
	).toBeInViewport({ ratio: 1 });
	const description = form.getByText("Your edits are still here");
	const recover = form.getByRole("button", {
		name: "Discard my edits and load latest",
	});
	await expect(recover).toBeInViewport({ ratio: 1 });
	const textBox = await description.boundingBox();
	const buttonBox = await recover.boundingBox();
	expect(buttonBox?.y).toBeGreaterThanOrEqual(
		(textBox?.y ?? 0) + (textBox?.height ?? 0)
	);
	await expect(form.getByLabel(HOLD(2))).toHaveValue("25");
	await press(recover, isMobile);
	await expect(form.getByLabel(HOLD(1))).toHaveValue("30");
	await expect(form.getByLabel(TARGET(2))).toHaveCount(0);
});

test("asks before leaving with unsaved edits", async ({
	page,
	isMobile,
	scheduleLibrary: _library,
}) => {
	await saveBisque(page);
	await page.goto("/#/");
	await press(page.getByRole("link", { name: "Bisque" }), isMobile);
	const form = page.getByRole("form", { name: "Schedule" });
	await form.getByLabel(RAMP(1)).fill("90");
	await page.goBack();
	const ask = page.getByRole("alertdialog", {
		name: "Discard unsaved changes?",
	});
	await press(ask.getByRole("button", { name: "Keep editing" }), isMobile);
	await expect(form.getByLabel(RAMP(1))).toHaveValue("90");
	await press(page.getByRole("link", { name: "All schedules" }), isMobile);
	await press(ask.getByRole("button", { name: "Discard changes" }), isMobile);
	await expect(
		page.getByRole("link", { name: "Schedules", exact: true })
	).toHaveAttribute("aria-current", "page");
});

test("inspects schedule endpoints on a narrow phone or desktop", async ({
	page,
	isMobile,
	scheduleLibrary: _library,
}) => {
	if (isMobile) {
		await page.setViewportSize({ width: 375, height: 730 });
	}
	await page.route("**/kiln/state", (route) => route.fulfill({ status: 503 }));
	const { id } = await saveBisque(page);
	await page.goto(`/#/schedules/${id}`);
	await expect(page.getByText("Assuming 20 °C")).toBeVisible();
	await expect(page.getByText("Estimated duration · 8h 23m")).toBeVisible();
	const chart = page.getByRole("slider", { name: "Schedule endpoints" });
	await chart.scrollIntoViewIfNeeded();
	const box = await chart.boundingBox();
	if (!box) {
		throw new Error("Missing preview");
	}
	const position = { x: box.width - 3, y: box.height / 2 };
	if (isMobile) {
		await chart.tap({ position });
	} else {
		await chart.hover({ position });
	}
	await expect(chart).toHaveAttribute(
		"aria-valuetext",
		"Step 2 · Hold end · 8h 23m · 950 °C"
	);
	await chart.press("ArrowLeft");
	await expect(chart).toHaveAttribute(
		"aria-valuetext",
		"Step 2 · Ramp end · 8h 8m · 950 °C"
	);
	await chart.press("ArrowLeft");
	await expect(
		page.getByText("Step 1 · Ramp end · 5h 48m · 600 °C")
	).toBeVisible();
	await expect(chart).toHaveCSS("touch-action", "pan-y");
	await page.getByLabel(TARGET(2)).fill("");
	await expect(page.getByText("Subtotal · Step 1 · 5h 48m")).toBeVisible();
	expect(
		await page.evaluate(
			() => document.documentElement.scrollWidth <= window.innerWidth
		)
	).toBe(true);
});

test("keeps the active field in view when a short ramp first appears", async ({
	page,
	scheduleLibrary: _library,
}) => {
	await page.setViewportSize({ width: 375, height: 550 });
	await page.route("**/kiln/state", (route) => route.fulfill({ status: 503 }));
	await page.goto("/#/new");
	await page.getByLabel(RAMP(1)).fill("9999");
	const target = page.getByLabel(TARGET(1));
	await target.fill("21");
	await expect(page.getByText("Estimated duration · <1s")).toBeVisible();
	await expect(target).toBeFocused();
	await expect(target).toBeInViewport({ ratio: 1 });
	const chart = page.getByRole("slider", { name: "Schedule endpoints" });
	// Distinct round labels, even under a second.
	await expect(chart.getByText("0.3s", { exact: true })).toBeVisible();
});

test("focusing a short mobile form keeps both actions at the bottom", async ({
	page,
	scheduleLibrary: _library,
}) => {
	await page.setViewportSize({ width: 390, height: 900 });
	await page.goto("/#/new");
	const save = page.getByRole("button", { name: "Save schedule" });
	const cancel = page.getByRole("link", { name: "Cancel" });
	const name = page.getByLabel("Schedule name");
	await expect(save).toBeVisible();
	const before = await save.boundingBox();
	expect(before?.y).toBeGreaterThan(820);
	await name.focus();
	await expect(name).toBeFocused();
	expect(await save.boundingBox()).toEqual(before);
	expect((await cancel.boundingBox())?.y).toBe(before?.y);
	await name.blur();
	expect(await save.boundingBox()).toEqual(before);
});
