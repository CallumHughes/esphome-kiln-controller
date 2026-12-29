import { ERROR_REASONS, KilnState } from "@esphome-kiln-controller/contract";
import { stepsHash } from "@esphome-kiln-controller/contract/steps-hash";
import type { Page } from "@playwright/test";
import recordedCooling from "../../../packages/contract/fixtures/firing/cooling.json" with {
	type: "json",
};
import recordedRunning from "../../../packages/contract/fixtures/firing/running.json" with {
	type: "json",
};
import recordedGap from "../../../packages/contract/fixtures/firing/running-gap.json" with {
	type: "json",
};
import bisque from "../../../packages/contract/fixtures/schedule-request/bisque.json" with {
	type: "json",
};
import heating from "../../../packages/contract/fixtures/state/heating-ramp.json" with {
	type: "json",
};
import cooling from "../../../packages/contract/fixtures/state/last-cooling.json" with {
	type: "json",
};
import { coolingAt90 } from "./cooling-kiln";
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
	await page.route("**/kiln/firing?*", (route) =>
		route.fulfill({ json: recordedRunning })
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
	polls,
}) => {
	const device = "http://kiln.test";
	const assets = "https://pages.test/esphome-kiln-controller";
	for (const file of ["index.js", "index.css"]) {
		// biome-ignore lint/performance/noAwaitInLoops: Register only the two device asset URLs before navigation.
		await page.route(`${assets}/${file}`, (route) =>
			route.fulfill({ path: `../web/dist/${file}` })
		);
	}
	const steps = Array.from({ length: 30 }, () => [80, 600, 0]);
	const { name } = heating.schedule;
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
						name,
						steps_hash: stepsHash(steps),
					},
				},
			});
		}
		if (path === "/kiln/firing") {
			return route.fulfill({
				json: { ...recordedRunning, schedule: { name, steps } },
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
	await expect(
		page.getByRole("list", { name: "Schedule steps" }).getByRole("listitem")
	).toHaveCount(steps.length);
	await page.evaluate(() => window.scrollTo(0, 250));
	const scroll = await page.evaluate(() => window.scrollY);
	expect(scroll).toBeGreaterThan(0);
	temperature = 325;
	await polls.next();
	await expect(page.getByText("325.0", { exact: true })).toBeVisible();
	expect(await page.evaluate(() => window.scrollY)).toBe(scroll);
	expect(
		await page.evaluate(
			() => document.documentElement.scrollWidth <= window.innerWidth
		)
	).toBe(true);
	// Only compact state is polled. The 30 steps came from one record.
	expect([...new Set(requests)]).toEqual([
		"GET /kiln/state",
		"GET /kiln/firing",
	]);
	expect(
		requests.filter((request) => request === "GET /kiln/firing")
	).toHaveLength(1);
});

const LAST_ENDPOINT = /Step 3 · Hold end .*700 °C/u;

test.describe("active simulator firing", () => {
	it.beforeEach(resetKiln);
	it.afterEach(resetKiln);

	it("can stop before the schedule arrives from the first firing page", async ({
		page,
		request,
		statusPage,
	}) => {
		expect((await request.post("/kiln/schedule", { data: bisque })).ok()).toBe(
			true
		);
		await page.route("**/kiln/firing?*", () => undefined);
		const pending = page.waitForRequest("**/kiln/firing?since=0");
		await statusPage.goto();
		await pending;
		await expect(
			page.getByRole("heading", { name: bisque.name })
		).toBeVisible();
		await expect(
			page.getByRole("list", { name: "Schedule steps" })
		).toHaveCount(0);
		await page.getByRole("button", { name: "Stop firing" }).click();
		const stopped = page.waitForResponse("**/kiln/schedule/cancel");
		await page
			.getByRole("alertdialog")
			.getByRole("button", { name: "Stop firing" })
			.click();
		expect((await stopped).ok()).toBe(true);
		expect(await (await request.get("/kiln/state")).json()).toMatchObject({
			running: false,
		});
	});

	it("inspects the planned curve across live updates", async ({
		request,
		page,
		polls,
		statusPage,
	}) => {
		const response = await request.post("/kiln/schedule", {
			data: bisque,
		});
		expect(response.ok()).toBe(true);
		const poll = page.waitForResponse("**/kiln/state");
		const record = page.waitForResponse("**/kiln/firing?since=0");
		await statusPage.goto();
		expect((await (await poll).json()).schedule).toEqual({
			name: bisque.name,
			steps_hash: stepsHash(bisque.schedule),
		});
		expect((await (await record).json()).schedule).toEqual({
			name: bisque.name,
			steps: bisque.schedule,
		});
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
		await polls.until((expectSoon) =>
			expectSoon(elapsed).not.toHaveText(initial)
		);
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
	await page.route("**/kiln/firing?*", (route) =>
		route.fulfill({
			json: { ...recordedRunning, started_at: startedAt, samples: [] },
		})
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

const ADVISORY = "Advisory opening threshold · 50 °C";
const COOL_ESTIMATE = /^Estimated to reach 50 °C ·/u;

test("shows the last firing while cooling and updates at the threshold", async ({
	page,
	polls,
}) => {
	let reading = cooling;
	await page.route("**/kiln/firing?*", (route) =>
		route.fulfill({
			// The kiln lost the firing's samples, but still has its details.
			json: { ...recordedCooling, samples: [], cooling: null },
		})
	);
	await page.route("**/kiln/state", (route) =>
		route.fulfill({ json: reading })
	);
	await page.goto("/#/status");
	await expect(page.getByRole("heading", { name: "Cooling" })).toBeVisible();
	await expect(
		page.getByText("Heater off. Keep the kiln closed.")
	).toBeVisible();
	// Once the record has arrived: it has no cooling samples, so no estimate.
	await expect(page.getByRole("heading", { name: "Drying" })).toBeVisible();
	const advisory = page.getByText(ADVISORY, { exact: true });
	await expect(advisory).toBeVisible();
	await expect(page.getByText(COOL_ESTIMATE)).toHaveCount(0);
	reading = {
		...cooling,
		temperature: 50,
		opening: { ...cooling.opening, phase: "ready" },
	};
	await polls.next();
	await expect(
		page.getByRole("heading", { name: "Ready to open" })
	).toBeVisible();
	await expect(advisory).toBeVisible();
});

const READY_ADVICE = "Heater off. Follow your kiln’s opening instructions.";
const CLEARS = "Leaving or reloading this page clears the measured line.";
const COOLING_RATE = /^Cooling (?:at|rate)/u;
const LAST_COOLING_SAMPLE = /^Cooling · .* · 83\.2 °C$/u;

const measured = (page: Page) => page.getByText("Measured", { exact: true });

/**
 * The points in each unbroken stretch of each line of this colour, as drawn. Read
 * from the SVG because the line has no text or role: the legend and the slider
 * would say the same without it.
 */
const stretches = (page: Page, line: "cooling" | "measured") =>
	page.getByRole("slider", { name: "Schedule endpoints" }).evaluate(
		(chart, color) =>
			[...chart.querySelectorAll(`path[stroke="${color}"]`)].map((path) =>
				(path.getAttribute("d") ?? "")
					.split("M")
					.slice(1)
					.map((stretch) => stretch.split("L").length)
			),
		`var(--color-${line})`
	);
const measuredStretches = (page: Page) => stretches(page, "measured");

test.describe("the kiln's recorded firing", () => {
	// 310 s in, so the clock is just past the record's last sample.
	const now = (heating.started_at + 310) * 1000;

	it("draws the same line after a reload, reading it once each time", async ({
		page,
	}) => {
		const reads: string[] = [];
		await page.clock.install({ time: now });
		await page.route("**/kiln/state", (route) =>
			// No reading, so only the record can draw the measured line.
			route.fulfill({ json: { ...heating, temperature: null } })
		);
		await page.route("**/kiln/firing?*", (route) => {
			reads.push(new URL(route.request().url()).search);
			return route.fulfill({ json: recordedRunning });
		});
		await page.goto("/#/status");
		await expect(measured(page)).toBeVisible();
		await expect.poll(() => measuredStretches(page)).toEqual([[6]]);
		await page.clock.runFor(30_000);
		await page.reload();
		await expect(measured(page)).toBeVisible();
		await expect.poll(() => measuredStretches(page)).toEqual([[6]]);
		await expect(page.getByText(CLEARS)).toHaveCount(0);
		expect(reads).toEqual(["?since=0", "?since=0"]);
	});

	it("leaves a gap in the line where the kiln has no samples", async ({
		page,
	}) => {
		await page.clock.install({ time: now });
		await page.route("**/kiln/state", (route) =>
			route.fulfill({
				json: { ...heating, id: recordedGap.id, temperature: null },
			})
		);
		await page.route("**/kiln/firing?*", (route) =>
			route.fulfill({ json: recordedGap })
		);
		await page.goto("/#/status");
		await expect(measured(page)).toBeVisible();
		await expect.poll(() => measuredStretches(page)).toEqual([[4, 2]]);
	});

	it("keeps live readings and Stop available when the kiln has no record", async ({
		page,
	}) => {
		await page.clock.install({ time: now });
		await page.route("**/kiln/state", (route) =>
			route.fulfill({ json: heating })
		);
		await page.route("**/kiln/firing?*", (route) =>
			route.fulfill({
				status: 404,
				json: { status: "error", reason: ERROR_REASONS.firingNone },
			})
		);
		const missing = page.waitForResponse("**/kiln/firing?*");
		await page.goto("/#/status");
		expect((await missing).status()).toBe(404);
		await expect(page.getByText("312.5", { exact: true })).toBeVisible();
		await expect(
			page.getByRole("list", { name: "Schedule steps" })
		).toHaveCount(0);
		await expect(page.getByText("Connected", { exact: true })).toBeVisible();
		await expect(page.getByRole("alert")).toHaveCount(0);
		await expect(
			page.getByRole("button", { name: "Stop firing" })
		).toBeEnabled();
	});

	it("stops the firing while a page of its record is still on the way", async ({
		page,
	}) => {
		const failed: string[] = [];
		page.on("requestfailed", (request) => failed.push(request.url()));
		await page.clock.install({ time: now });
		await page.route("**/kiln/state", (route) =>
			route.fulfill({ json: heating })
		);
		await page.route("**/kiln/firing?*", (route) => {
			const first = route.request().url().endsWith("since=0");
			// The second page never arrives.
			return first
				? route.fulfill({ json: { ...recordedRunning, more: true } })
				: undefined;
		});
		await page.route("**/kiln/schedule/cancel", (route) =>
			route.fulfill({ json: { status: "ok" } })
		);
		const second = page.waitForRequest("**/kiln/firing?since=6");
		await page.goto("/#/status");
		await second;
		// Live readings and Stop remain available while the record is incomplete.
		await expect(page.getByText("312.5", { exact: true })).toBeVisible();
		await page.getByRole("button", { name: "Stop firing" }).click();
		const stopped = page.waitForResponse("**/kiln/schedule/cancel");
		await page
			.getByRole("alertdialog")
			.getByRole("button", { name: "Stop firing" })
			.click();
		expect((await stopped).ok()).toBe(true);
		expect(failed.some((url) => url.endsWith("since=6"))).toBe(true);
	});

	it("draws the last firing's cooling", async ({ page }) => {
		await page.route("**/kiln/state", (route) =>
			route.fulfill({
				json: {
					...cooling,
					// Without a reading the line ends at the last recorded sample.
					temperature: null,
					opening: { ...cooling.opening, phase: "unknown", valid_for_ms: 0 },
				},
			})
		);
		await page.route("**/kiln/firing?*", (route) =>
			route.fulfill({ json: recordedCooling })
		);
		await page.goto("/#/status");
		await expect(
			page.getByRole("heading", { name: "Last firing" })
		).toBeVisible();
		const chart = page.getByRole("slider", { name: "Schedule endpoints" });
		await chart.press("End");
		await expect(chart).toHaveAttribute("aria-valuetext", LAST_COOLING_SAMPLE);
		// The firing up to where the cooling starts, then the cooling with one
		// sample after a gap.
		await expect.poll(() => measuredStretches(page)).toEqual([[11]]);
		expect(await stretches(page, "cooling")).toEqual([[4, 1]]);
		// The gap leaves too few samples, and the sensor has no reading.
		await expect(page.getByText(COOLING_RATE)).toHaveCount(0);
		await expect(page.getByText(COOL_ESTIMATE)).toHaveCount(0);
	});

	it("shows the cooling rate and estimate at once, also after a reload", async ({
		page,
	}) => {
		const { state, record } = coolingAt90;
		await page.route("**/kiln/state", (route) =>
			route.fulfill({ json: state })
		);
		await page.route("**/kiln/firing?*", (route) =>
			route.fulfill({ json: record })
		);
		await page.goto("/#/status");
		const rate = page.getByText("Cooling at 90 °C/h", { exact: true });
		const estimate = page.getByText(COOL_ESTIMATE);
		await expect(rate).toBeVisible();
		await expect(estimate).toBeVisible();
		await page.reload();
		await expect(rate).toBeVisible();
		await expect(estimate).toBeVisible();
		await expect(
			page.getByText("Heater off. Keep the kiln closed.")
		).toBeVisible();
		await expect(page.getByText(ADVISORY)).toHaveCount(0);
	});
});

test.describe("a firing recorded by the simulator", () => {
	it.beforeEach(resetKiln);
	it.afterEach(resetKiln);

	it("keeps its line across a reload and shows it once stopped", async ({
		page,
		polls,
		request,
	}) => {
		const started = await request.post("/kiln/schedule", { data: bisque });
		expect(started.ok()).toBe(true);
		await page.goto("/#/status");
		await expect(measured(page)).toBeVisible();
		await page.reload();
		await expect(measured(page)).toBeVisible();
		await expect(page.getByText(CLEARS)).toHaveCount(0);

		const cancelled = await request.post("/kiln/schedule/cancel");
		expect(cancelled.ok()).toBe(true);
		await polls.until((expectSoon) =>
			expectSoon(
				page.getByRole("heading", { name: "Last firing" })
			).toBeVisible()
		);
		await expect(
			page.getByRole("slider", { name: "Schedule endpoints" })
		).toBeVisible();
		await expect(measured(page)).toBeVisible();
	});

	it("shows how a stopped firing ended without its details, then loads them", async ({
		page,
		polls,
		request,
		statusPage,
	}) => {
		const started = await request.post("/kiln/schedule", { data: bisque });
		expect(started.ok()).toBe(true);
		await statusPage.goto();
		const name = page.getByRole("heading", { name: bisque.name });
		const steps = page
			.getByRole("list", { name: "Schedule steps" })
			.getByRole("listitem");
		await expect(name).toBeVisible();
		await expect(steps).toHaveCount(bisque.schedule.length);

		// Reads after the stop wait here, then fail.
		const held = Promise.withResolvers<void>();
		await page.route("**/kiln/firing?*", async (route) => {
			await held.promise;
			await route.fulfill({ status: 500 });
		});
		const pending = page.waitForRequest("**/kiln/firing?*");
		await page.getByRole("button", { name: "Stop firing" }).click();
		const stopped = page.waitForResponse("**/kiln/schedule/cancel");
		await page
			.getByRole("alertdialog")
			.getByRole("button", { name: "Stop firing" })
			.click();
		expect((await stopped).ok()).toBe(true);
		const { last_firing } = KilnState.parse(
			await (await request.get("/kiln/state")).json()
		);
		const endedAt = last_firing?.ended_at ?? 0;
		expect(endedAt).toBeGreaterThan(0);
		const ended = await page.evaluate(
			(seconds) => new Date(seconds * 1000).toLocaleString(),
			endedAt
		);
		const expectEnd = async () => {
			await expect(
				page.getByRole("heading", { name: "Last firing" })
			).toBeVisible();
			await expect(page.getByText("Cancelled", { exact: true })).toBeVisible();
			await expect(page.getByText(ended, { exact: true })).toBeVisible();
			await expect(
				page.getByRole("heading", { name: "Ready to open" })
			).toBeVisible();
			await expect(page.getByText(READY_ADVICE)).toBeVisible();
		};

		await polls.until((expectSoon) =>
			expectSoon(
				page.getByRole("heading", { name: "Ready to open" })
			).toBeVisible()
		);
		await pending;
		await expectEnd();
		// Still waiting for the record after all of those.
		await expect(page.getByText("Loading firing details…")).toBeVisible();

		held.resolve();
		// Status retries a failed read twice before it gives up.
		await polls.until((expectSoon) =>
			expectSoon(page.getByText("Firing details unavailable.")).toBeVisible()
		);
		await expectEnd();
		const peak = page.getByText("Peak temperature", { exact: true });
		await expect(name).toHaveCount(0);
		await expect(peak).toHaveCount(0);
		await expect(steps).toHaveCount(0);

		await page.unroute("**/kiln/firing?*");
		await page.getByRole("button", { name: "Retry loading details" }).click();
		await expect(name).toBeVisible();
		await expect(peak).toBeVisible();
		await expect(steps).toHaveCount(bisque.schedule.length);
		await expect(page.getByRole("heading", { name: "Status" })).toBeFocused();
		await expect(page.getByText("Firing details unavailable.")).toHaveCount(0);
	});
});
