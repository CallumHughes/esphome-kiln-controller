import AxeBuilder from "@axe-core/playwright";
import type { ScheduleStep } from "@esphome-kiln-controller/contract";
import {
	ERROR_REASONS,
	SavedSchedule,
} from "@esphome-kiln-controller/contract";
import type { APIRequestContext, Page } from "@playwright/test";
import { coolingAt90 } from "./cooling-kiln";
import { expect, test as it, scheduleLibrary, test } from "./fixtures";
import { powerCut } from "./power-cut";
import { resetKiln } from "./reset-kiln";

// Accessibility and phone layout of every page and dialog (#49). In each
// state axe finds no WCAG 2.2 A or AA violations other than colour contrast,
// nothing scrolls sideways, and controls are at least 44 px square on the
// mobile project (at 320 CSS px, WCAG's reflow width) and 24 px on desktop.
// Focus after actions that remove the focused control is covered by the
// unit tests.

const WCAG_TAGS = [
	"wcag2a",
	"wcag2aa",
	"wcag21a",
	"wcag21aa",
	"wcag22a",
	"wcag22aa",
];
// Fingertip size on phones; WCAG 2.2's minimum (2.5.8) for a mouse.
const TOUCH_TARGET = 44;
const POINTER_TARGET = 24;
const ELAPSED = /^Elapsed/u;

const bisque: ScheduleStep[] = [
	[100, 600, 0],
	[150, 1000, 10],
	[80, 1220, 15],
];

async function resetLibrary({ request }: { request: APIRequestContext }) {
	await resetKiln({ request });
	await scheduleLibrary(request).clear();
}

async function save(request: APIRequestContext, name: string) {
	const response = await request.post("/kiln/schedules", {
		data: { name, schedule: bisque },
	});
	expect(response.ok()).toBe(true);
	return SavedSchedule.parse(await response.json()).id;
}

/** Opens the firing markers' details, with the cone table and sources. */
async function openMarkerDetails(page: Page) {
	await page.getByText("About the firing markers").click();
	await expect(page.getByRole("table")).toBeVisible();
	await expect(page.getByRole("link", { name: "(PDF)" })).toBeVisible();
}

// Dialogs and menus zoom in, which shrinks what they measure until it ends.
function settled(page: Page) {
	return page.waitForFunction(() =>
		document
			.getAnimations()
			.every((animation) => animation.playState !== "running")
	);
}

/** Visible, enabled controls smaller than `minimum`, as "name WxH". */
function smallTargets(page: Page, minimum: number) {
	return page.evaluate((size) => {
		const controls = document.querySelectorAll<HTMLElement>(
			"a[href], button, input, summary, textarea, [role=slider], [role=menuitem]"
		);
		return [...controls].flatMap((control) => {
			// Clicking a checkbox's label ticks it, so the label is its target.
			const label =
				control instanceof HTMLInputElement && control.type === "checkbox"
					? control.closest("label")
					: null;
			const { width, height } = (label ?? control).getBoundingClientRect();
			const hidden = width <= 1 || height <= 1;
			const disabled = control.matches(":disabled, [aria-disabled=true]");
			if (hidden || disabled || (width >= size && height >= size)) {
				return [];
			}
			const name =
				control.getAttribute("aria-label") ??
				(label ?? control).textContent ??
				"";
			return [`${name.trim()} ${Math.round(width)}x${Math.round(height)}`];
		});
	}, minimum);
}

async function expectAccessible(page: Page, isMobile: boolean) {
	await settled(page);
	const { violations } = await new AxeBuilder({ page })
		.withTags(WCAG_TAGS)
		// The UI still uses the default shadcn theme. Check contrast once it's
		// rebranded.
		.disableRules("color-contrast")
		.analyze();
	expect(
		violations.map(({ id, nodes }) => ({
			id,
			targets: nodes.map((node) => node.target.join(" ")),
		}))
	).toEqual([]);
	const minimum = isMobile ? TOUCH_TARGET : POINTER_TARGET;
	expect(await smallTargets(page, minimum)).toEqual([]);
	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth - window.innerWidth
	);
	expect(overflow).toBeLessThanOrEqual(0);

	const overlays = page
		.getByRole("dialog")
		.or(page.getByRole("alertdialog"))
		.or(page.getByRole("menu"))
		.filter({ visible: true });
	const measurements = await overlays.evaluateAll((elements) =>
		elements.map((element) => {
			const { left, top, right, bottom } = element.getBoundingClientRect();
			return {
				left,
				top,
				right,
				bottom,
				viewportWidth: window.innerWidth,
				viewportHeight: window.innerHeight,
				scrollWidth: element.scrollWidth,
				clientWidth: element.clientWidth,
			};
		})
	);
	for (const overlay of measurements) {
		expect(overlay.left).toBeGreaterThanOrEqual(0);
		expect(overlay.top).toBeGreaterThanOrEqual(0);
		expect(overlay.right).toBeLessThanOrEqual(overlay.viewportWidth);
		expect(overlay.bottom).toBeLessThanOrEqual(overlay.viewportHeight);
		expect(overlay.scrollWidth).toBeLessThanOrEqual(overlay.clientWidth);
	}
}

test.beforeEach(async ({ isMobile, page, request }) => {
	await resetLibrary({ request });
	if (isMobile) {
		await page.setViewportSize({ width: 320, height: 640 });
	}
});
test.afterEach(resetLibrary);

for (const colorScheme of ["light", "dark"] as const) {
	test.describe(`${colorScheme} theme`, () => {
		it.use({ colorScheme });

		it("schedule list, menus and dialogs", async ({
			isMobile,
			page,
			request,
		}) => {
			await page.goto("/#/");
			await expect(page.getByText("No saved schedules")).toBeVisible();
			await expectAccessible(page, isMobile);

			await save(request, "Bisque 04");
			await save(request, "Glaze cone 6 with a long name that has to wrap");
			await page.reload();
			const list = page.getByRole("list", { name: "Saved schedules" });
			await expect(list.getByRole("listitem")).toHaveCount(2);
			await expectAccessible(page, isMobile);

			const actions = page.getByRole("button", {
				name: "More actions for Bisque 04",
			});
			await actions.click();
			await expect(page.getByRole("menu")).toBeVisible();
			await expectAccessible(page, isMobile);

			await page.getByRole("menuitem", { name: "Rename" }).click();
			const rename = page.getByRole("dialog");
			await rename.getByLabel("Schedule name").fill("");
			await rename.getByRole("button", { name: "Rename" }).click();
			await expect(rename.getByText("Enter a name.")).toBeVisible();
			await expectAccessible(page, isMobile);
			await rename.getByRole("button", { name: "Cancel" }).click();

			await actions.click();
			await page.getByRole("menuitem", { name: "Duplicate" }).click();
			const duplicate = page.getByRole("dialog", {
				name: "Duplicate schedule",
			});
			await expect(duplicate.getByLabel("Name of copy")).toHaveValue(
				"Bisque 04 copy"
			);
			await expectAccessible(page, isMobile);
			await duplicate.getByRole("button", { name: "Cancel" }).click();

			await actions.click();
			await page.getByRole("menuitem", { name: "Delete" }).click();
			await expect(page.getByRole("alertdialog")).toBeVisible();
			await expectAccessible(page, isMobile);
		});

		it("schedule editor with errors, CSV import and unsaved changes", async ({
			isMobile,
			page,
			request,
		}) => {
			await page.goto("/#/new");
			await page.getByRole("button", { name: "Save schedule" }).click();
			await expect(page.getByText("Enter a name.")).toBeVisible();
			await expectAccessible(page, isMobile);

			await page.getByRole("button", { name: "Import CSV" }).click();
			await expect(page.getByRole("dialog")).toBeVisible();
			await expectAccessible(page, isMobile);
			await page.keyboard.press("Escape");

			const id = await save(request, "Bisque 04");
			await page.goto(`/#/schedules/${id}`);
			await page.getByLabel("Step 2 Target (°C)").fill("1050");
			await expect(
				page.getByRole("button", { name: "Save changes" })
			).toBeVisible();
			await expectAccessible(page, isMobile);

			await openMarkerDetails(page);
			await expectAccessible(page, isMobile);
			// Editing on keeps them open, and the chart follows the new peak.
			await page.getByLabel("Step 3 Target (°C)").fill("1222");
			await expect(page.getByText("Cone 6 · 1222 °C")).toBeVisible();
			await expect(page.getByRole("table")).toBeVisible();
			await page.getByLabel("Show firing markers").uncheck();
			await expect(page.getByText("Cone 6 · 1222 °C")).toBeHidden();
			await expect(page.getByRole("table")).toBeVisible();

			await page.getByRole("link", { name: "All schedules" }).click();
			await expect(
				page.getByRole("heading", { name: "Discard unsaved changes?" })
			).toBeVisible();
			await expectAccessible(page, isMobile);
		});

		it("firing controls and live status", async ({
			isMobile,
			page,
			polls,
			request,
		}) => {
			const id = await save(request, "Bisque 04");
			await page.goto(`/#/schedules/${id}`);
			await page.getByRole("button", { name: "Start firing" }).click();
			const dialog = page.getByRole("alertdialog");
			await expect(
				dialog.getByRole("button", { name: "Start firing" })
			).toBeEnabled();
			await expectAccessible(page, isMobile);

			await dialog.getByRole("button", { name: "Start firing" }).click();
			await expect(page.getByText("Step 1 of 3")).toBeVisible();
			await expect(page.getByText(ELAPSED)).toBeVisible();
			await expectAccessible(page, isMobile);

			await page.getByRole("button", { name: "Stop firing" }).click();
			await expect(dialog).toBeVisible();
			await expectAccessible(page, isMobile);
			await dialog.getByRole("button", { name: "Stop firing" }).click();
			await expect(page.getByText("Cancelled", { exact: true })).toBeVisible();
			await polls.until((expectSoon) =>
				expectSoon(
					page.getByRole("heading", { name: "Ready to open" })
				).toBeVisible()
			);
			// The last firing's chart, drawn from the kiln's record.
			await expect(
				page.getByRole("slider", { name: "Schedule endpoints" })
			).toBeVisible();
			await expectAccessible(page, isMobile);
		});

		it("cooling with its rate and estimated time", async ({
			isMobile,
			page,
		}) => {
			await page.route("**/kiln/state", (route) =>
				route.fulfill({ json: coolingAt90.state })
			);
			await page.route("**/kiln/firing?*", (route) =>
				route.fulfill({ json: coolingAt90.record })
			);
			await page.goto("/#/status");
			await expect(page.getByText("Cooling at 90 °C/h")).toBeVisible();
			await expect(page.getByText("Estimated to reach 50 °C")).toBeVisible();
			await expect(
				page.getByRole("slider", { name: "Schedule endpoints" })
			).toBeVisible();
			await expectAccessible(page, isMobile);
			await openMarkerDetails(page);
			await expectAccessible(page, isMobile);
		});

		it("last firing without its details", async ({ isMobile, page }) => {
			await page.route("**/kiln/state", (route) =>
				route.fulfill({ json: coolingAt90.state })
			);
			await page.route("**/kiln/firing?*", (route) =>
				route.fulfill({
					status: 404,
					json: { status: "error", reason: ERROR_REASONS.firingNone },
				})
			);
			await page.goto("/#/status");
			await expect(page.getByText("Firing details unavailable.")).toBeVisible();
			await expect(
				page.getByRole("button", { name: "Retry loading details" })
			).toBeVisible();
			await expectAccessible(page, isMobile);
		});

		it("interrupted firing and its dialogs", async ({
			isMobile,
			page,
			polls,
			request,
		}) => {
			const started = await request.post("/kiln/schedule", {
				data: { name: "Bisque 04", schedule: bisque },
			});
			expect(started.ok()).toBe(true);
			await powerCut(request, { outage_seconds: 0 });
			await page.goto("/#/status");
			const resume = page.getByRole("button", { name: "Resume firing" });
			await expect(resume).toBeEnabled();
			await expectAccessible(page, isMobile);

			const dialog = page.getByRole("alertdialog");
			await resume.click();
			await expect(dialog).toBeVisible();
			await expectAccessible(page, isMobile);
			await dialog.getByRole("button", { name: "Don't resume" }).click();

			await page.getByRole("button", { name: "Discard" }).click();
			await expect(dialog).toBeVisible();
			await expectAccessible(page, isMobile);
			await dialog.getByRole("button", { name: "Keep for review" }).click();

			// Resumed once, then cut again: the card explains why it can't resume.
			await resume.click();
			await dialog.getByRole("button", { name: "Resume firing" }).click();
			await expect(page.getByText(ELAPSED)).toBeVisible();
			await powerCut(request, { outage_seconds: 0 });
			await polls.until((expectSoon) => expectSoon(resume).toBeDisabled());
			await expect(
				page.getByText("This firing can't be resumed now.")
			).toBeVisible();
			await expectAccessible(page, isMobile);
		});

		it("pages that aren't found", async ({ isMobile, page }) => {
			await page.goto("/#/missing");
			await expect(
				page.getByRole("heading", { name: "Page not found" })
			).toBeVisible();
			await expectAccessible(page, isMobile);

			await page.goto("/#/schedules/missing");
			await expect(
				page.getByRole("heading", { name: "Schedule not found" })
			).toBeVisible();
			await expectAccessible(page, isMobile);
		});
	});
}
