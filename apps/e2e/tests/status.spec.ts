import bisque from "../../../packages/contract/fixtures/schedule-request/bisque.json" with {
	type: "json",
};
import heating from "../../../packages/contract/fixtures/state/heating-ramp.json" with {
	type: "json",
};
import cooling from "../../../packages/contract/fixtures/state/last-cooling.json" with {
	type: "json",
};
import { SIMULATOR_URL } from "../servers";
import { expect, test as it, test } from "./fixtures";
import { resetKiln } from "./reset-kiln";

test("navigates between Schedules and live simulator status", async ({
	page,
	statusPage,
}) => {
	await page.goto("/#/");
	await expect(
		page.getByRole("heading", { name: "Schedules", exact: true })
	).toBeVisible();
	await statusPage.open();
	// Previous tests can leave a recent firing on the shared simulator.
	await expect(
		page
			.getByText("No schedule running")
			.or(page.getByRole("heading", { name: "Last firing" }))
	).toBeVisible();
	await expect(page.getByText("Connected", { exact: true })).toBeVisible();
	await page.goBack();
	await expect(
		page.getByRole("link", { name: "Create schedule" })
	).toBeVisible();
	await page.goto("/#/unknown");
	await page.getByRole("link", { name: "Back to schedules" }).click();
	await expect(page).toHaveURL("/#/");
});

test("returns to Status with a live reading and polls no faster than one page", async ({
	page,
	statusPage,
}) => {
	const requests: number[] = [];
	page.on("request", (request) => {
		if (new URL(request.url()).pathname === "/kiln/state") {
			requests.push(Date.now());
		}
	});
	await page.goto("/#/");
	await statusPage.open();
	const connected = page.getByText("Connected", { exact: true });
	await expect(connected).toBeVisible();
	// Hold back every later answer: a return visit made while the reading is
	// live must show it without waiting for the kiln.
	await page.route("**/kiln/state", () => undefined);
	const started = Date.now();
	const before = requests.length;
	for (let visit = 0; visit < 3; visit += 1) {
		// biome-ignore lint/performance/noAwaitInLoops: each visit follows the last
		await page.getByRole("link", { name: "Schedules", exact: true }).click();
		await expect(
			page.getByRole("heading", { name: "Schedules", exact: true })
		).toBeVisible();
		await statusPage.open();
		await expect(connected).toBeVisible();
		await expect(page.getByText("Reconnecting…")).toHaveCount(0);
		await expect(page.getByText("Showing the last known readings")).toHaveCount(
			0
		);
	}
	// Moving between pages sends no request of its own: at most one poll
	// every 5 s, as on a single page.
	const polls = Math.ceil((Date.now() - started) / 5000) + 1;
	expect(requests.length - before).toBeLessThanOrEqual(polls);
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
			route.fulfill({ path: `../web/dist/${file}` })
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
	await expect(page.getByText("312.5", { exact: true })).toBeVisible();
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
	await expect(page.getByText("325.0", { exact: true })).toBeVisible({
		timeout: 12_000,
	});
	expect(await page.evaluate(() => window.scrollY)).toBe(scroll);
	expect(
		await page.evaluate(
			() => document.documentElement.scrollWidth <= window.innerWidth
		)
	).toBe(true);
	expect([...new Set(requests)]).toEqual(["GET /kiln/state"]);
});

const LAST_ENDPOINT = /Step 3 · Hold end .*700 °C/u;

test.describe("active simulator firing", () => {
	it.beforeEach(resetKiln);
	it.afterEach(resetKiln);

	it("inspects the planned curve across live updates", async ({
		request,
		page,
		statusPage,
	}) => {
		const response = await request.post(`${SIMULATOR_URL}/kiln/schedule`, {
			data: bisque,
		});
		expect(response.ok()).toBe(true);
		await statusPage.goto();
		await expect(
			page.getByRole("heading", { name: bisque.name })
		).toBeVisible();
		await expect(page.getByText("Step 1 of 3")).toBeVisible();
		await expect(page.getByRole("time")).toBeVisible();
		const chart = page.getByRole("slider", { name: "Schedule endpoints" });
		await chart.press("End");
		await expect(chart).toHaveAttribute("aria-valuetext", LAST_ENDPOINT);
		const elapsed = page.getByText("Elapsed ·");
		const initial = await elapsed.innerText();
		await expect(elapsed).not.toHaveText(initial, { timeout: 12_000 });
		await expect(chart).toBeFocused();
		await expect(chart).toHaveAttribute("aria-valuetext", LAST_ENDPOINT);
		expect(
			await page.evaluate(
				() => document.documentElement.scrollWidth <= window.innerWidth
			)
		).toBe(true);
	});
});

test("labels overnight firings with local dates and times", async ({
	page,
}) => {
	const { startedAt, start, midnight, now, finish } = await page.evaluate(
		() => {
			const clock = new Intl.DateTimeFormat(undefined, {
				day: "numeric",
				month: "short",
				hour: "2-digit",
				minute: "2-digit",
			});
			const date = new Date(2026, 11, 19, 22, 30);
			return {
				startedAt: date.getTime() / 1000,
				start: clock.format(date),
				midnight: clock.format(new Date(2026, 11, 20)),
				now: clock.format(new Date(2026, 11, 19, 23, 30)),
				finish: clock.format(new Date(2026, 11, 20, 11, 9, 15)),
			};
		}
	);
	// Within the firing, so the measured reading doesn't extend the axis.
	await page.clock.install({ time: (startedAt + 3600) * 1000 });
	await page.route("**/kiln/state", (route) =>
		route.fulfill({ json: { ...heating, started_at: startedAt } })
	);
	await page.goto("/#/status");
	await expect(page.getByText("Local time")).toBeVisible();
	const chart = page.getByRole("slider", { name: "Schedule endpoints" });
	// Ticks fall on whole hours, as many as fit; midnight is on every width.
	await expect(chart.getByText(midnight, { exact: true })).toBeVisible();
	await chart.press("Home");
	await chart.press("ArrowRight");
	await expect(chart).toHaveAttribute(
		"aria-valuetext",
		`Measured · ${now} · 312.5 °C`
	);
	await chart.press("Home");
	await expect(chart).toHaveAttribute(
		"aria-valuetext",
		`Start · ${start} · 21 °C`
	);
	await chart.press("End");
	await expect(chart).toHaveAttribute(
		"aria-valuetext",
		`Step 3 · Hold end · ${finish} · 700 °C`
	);
});

test("shows the last firing while cooling and updates at the threshold", async ({
	page,
}) => {
	let reading = cooling;
	await page.route("**/kiln/state", (route) =>
		route.fulfill({ json: reading })
	);
	await page.goto("/#/status");
	await expect(page.getByRole("heading", { name: "Cooling" })).toBeVisible();
	await expect(
		page.getByText("Heater off. Keep the kiln closed.")
	).toBeVisible();
	await expect(page.getByRole("heading", { name: "Bisque" })).toBeVisible();
	reading = {
		...cooling,
		temperature: 50,
		opening: { ...cooling.opening, phase: "ready" },
	};
	await expect(
		page.getByRole("heading", { name: "Ready to open" })
	).toBeVisible({ timeout: 12_000 });
});
