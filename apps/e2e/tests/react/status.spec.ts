import heating from "../../../../packages/contract/fixtures/state/heating-ramp.json" with {
	type: "json",
};
import { expect, test } from "../fixtures";

test("navigates between Schedules and live simulator status", async ({
	page,
	statusPage,
}) => {
	await page.goto("/#/");
	await expect(
		page.getByRole("heading", { name: "Schedules", exact: true })
	).toBeVisible();
	await statusPage.open();
	await expect(page.getByText("No schedule running")).toBeVisible();
	await expect(page.getByText("Connected", { exact: true })).toBeVisible();
	await page.goBack();
	await expect(
		page.getByRole("button", { name: "Create schedule" })
	).toBeVisible();
	await page.goto("/#/unknown");
	await page.getByRole("link", { name: "Back to schedules" }).click();
	await expect(page).toHaveURL("/#/");
});

test("highlights the active step in both system colour schemes", async ({
	page,
}) => {
	await page.route("**/kiln/state", (route) =>
		route.fulfill({ json: heating })
	);
	await page.emulateMedia({ colorScheme: "light" });
	await page.goto("/#/status");
	const steps = page
		.getByRole("list", { name: "Schedule steps" })
		.getByRole("listitem");
	await expect(steps.first()).toHaveAttribute("aria-current", "step");
	const backgrounds = () =>
		steps.evaluateAll((rows) =>
			rows.map((row) => getComputedStyle(row).backgroundColor)
		);
	const [lightActive, lightInactive] = await backgrounds();
	expect(lightActive).not.toBe(lightInactive);
	await page.emulateMedia({ colorScheme: "dark" });
	const [darkActive, darkInactive] = await backgrounds();
	expect(darkActive).not.toBe(darkInactive);
	expect(darkActive).not.toBe(lightActive);
});

test("runs on a device page with only the two external assets and preserves scroll across polls", async ({
	page,
}) => {
	const device = "http://kiln.test";
	const assets = "https://pages.test/esphome-kiln-controller";
	for (const file of ["index.js", "index.css"]) {
		// biome-ignore lint/performance/noAwaitInLoops: Register only the two device asset URLs before navigation.
		await page.route(`${assets}/${file}`, (route) =>
			route.fulfill({ path: `../react-web/dist/${file}` })
		);
	}
	let { temperature } = heating;
	const requests: string[] = [];
	await page.route(`${device}/**`, (route) => {
		const request = route.request();
		const path = new URL(request.url()).pathname;
		if (path === "/") {
			return route.fulfill({
				contentType: "text/html",
				// ESPHome 2026.12 build_index_html() output with css_url/js_url set; it has no viewport meta.
				body: `<!DOCTYPE html><html><head><meta charset=UTF-8><link rel=icon href=data:><link rel=stylesheet href="${assets}/index.css"></head><body><esp-app></esp-app><script src="${assets}/index.js"></script></body></html>`,
			});
		}
		requests.push(`${request.method()} ${path}`);
		if (path === "/kiln/state") {
			return route.fulfill({
				json: {
					...heating,
					temperature,
					schedule: {
						...heating.schedule,
						steps: new Array(30).fill(heating.schedule.steps[0]),
					},
				},
			});
		}
		return route.abort();
	});
	await page.goto(`${device}/#/status`);
	await expect(page.getByText("312.5")).toBeVisible();
	// Mobile browsers lay out at ~980px unless the UI adds a viewport meta tag.
	expect(await page.evaluate(() => window.innerWidth)).toBe(
		page.viewportSize()?.width
	);
	await expect(page.getByRole("heading", { name: "Status" })).toHaveCSS(
		"font-weight",
		"600"
	);
	await page.evaluate(() => window.scrollTo(0, 250));
	const scroll = await page.evaluate(() => window.scrollY);
	expect(scroll).toBeGreaterThan(0);
	temperature = 325;
	await expect(page.getByText("325.0")).toBeVisible({ timeout: 12_000 });
	expect(await page.evaluate(() => window.scrollY)).toBe(scroll);
	expect(
		await page.evaluate(
			() => document.documentElement.scrollWidth <= window.innerWidth
		)
	).toBe(true);
	expect([...new Set(requests)]).toEqual(["GET /kiln/state"]);
});
