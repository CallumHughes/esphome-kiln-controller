// The one place specs get `test` and `expect` from. The suite is small, so the
// fixtures hand out plain helper functions rather than page-object classes.
import { ScheduleLibrary } from "@esphome-kiln-controller/contract";
import type { APIRequestContext, Page, Request } from "@playwright/test";
import { test as base, expect as baseExpect } from "@playwright/test";
import { startKiln, startPreview, UNREACHABLE_KILN_URL } from "../servers";

// POLL_INTERVAL in apps/web/src/lib/kiln-state.ts: how often Status reads the kiln.
const POLL_INTERVAL = 5000;

function statusPage(page: Page) {
	return {
		// through the navbar, as a user gets there from Schedules
		open: () => page.getByRole("link", { name: "Status", exact: true }).click(),
		goto: () => page.goto("/#/status"),
	};
}

const isStatePoll = (request: Request) =>
	request.method() === "GET" &&
	new URL(request.url()).pathname.endsWith("/kiln/state");

// The page's clock runs as normal, but a test can move it on to the next poll
// rather than wait for it.
function polls(page: Page) {
	const soon = baseExpect.configure({ timeout: 1000 });

	// Brings the next poll forward to now. The page's clock is first set a poll
	// interval back, so after the fast-forward it shows the real time again:
	// Status compares it with the simulator's firing start time, which runs in
	// real time. Resolves with the request the poll sent, or null if it sent
	// none because it joined a request already in flight.
	async function bringPollForward() {
		await page.clock.setSystemTime(Date.now() - POLL_INTERVAL);
		const sent = page
			.waitForRequest(isStatePoll, { timeout: 1000 })
			.catch(() => null);
		await page.clock.fastForward(POLL_INTERVAL);
		return sent;
	}

	/**
	 * Brings polls forward until one sends a request of its own, then waits
	 * for its response. A poll that joins a request sent before the test
	 * changed the kiln would return the old state.
	 */
	async function next() {
		for (let attempt = 0; attempt < 5; attempt += 1) {
			// biome-ignore lint/performance/noAwaitInLoops: each poll waits for the one before
			const request = await bringPollForward();
			if (request) {
				await request.response();
				return;
			}
		}
		throw new Error("Status didn't send a new /kiln/state request");
	}

	return {
		/** Brings the next poll forward and waits for its reading. */
		next,
		/**
		 * Brings polls forward one at a time until `assertion` passes. Use it
		 * when the kiln's state may change a moment after the test asks.
		 */
		until: (assertion: (expectSoon: typeof soon) => Promise<unknown>) =>
			baseExpect(async () => {
				await next();
				await assertion(soon);
			}).toPass({ timeout: 15_000 }),
	};
}

// The kiln's saved schedules, through the UI's own origin.
export function scheduleLibrary(request: APIRequestContext) {
	return {
		async clear() {
			const response = await request.get("/kiln/schedules");
			const { schedules } = ScheduleLibrary.parse(await response.json());
			for (const { id, revision } of schedules) {
				// biome-ignore lint/performance/noAwaitInLoops: the kiln saves one change at a time
				const deleted = await request.post(`/kiln/schedules/${id}/delete`, {
					data: { revision },
				});
				if (!deleted.ok()) {
					throw new Error(
						`Could not delete schedule ${id}: ${deleted.status()}`
					);
				}
			}
		},
	};
}

interface Fixtures {
	polls: ReturnType<typeof polls>;
	scheduleLibrary: ReturnType<typeof scheduleLibrary>;
	statusPage: ReturnType<typeof statusPage>;
}

export interface KilnOptions {
	/** The kiln the UI talks to: the worker's simulator, or one that's down. */
	kiln: "simulator" | "unreachable";
}

interface WorkerFixtures extends KilnOptions {
	kilnUrl: string;
	uiUrl: string;
}

export const test = base.extend<Fixtures, WorkerFixtures>({
	kiln: ["simulator", { scope: "worker", option: true }],
	// Each worker has its own kiln and preview, so workers run side by side.
	// Tests in one worker still share them, one test at a time.
	kilnUrl: [
		async ({ kiln }, use) => {
			if (kiln === "unreachable") {
				await use(UNREACHABLE_KILN_URL);
				return;
			}
			const simulator = await startKiln();
			await use(simulator.url);
			await simulator.close();
		},
		{ scope: "worker" },
	],
	uiUrl: [
		async ({ kilnUrl }, use) => {
			const ui = await startPreview(kilnUrl);
			await use(ui.url);
			await ui.close();
		},
		{ scope: "worker" },
	],
	baseURL: ({ uiUrl }, use) => use(uiUrl),
	polls: async ({ page }, use) => {
		await page.clock.install();
		await use(polls(page));
	},
	// Starts and ends each test that uses it with an empty library.
	scheduleLibrary: async ({ request }, use) => {
		const library = scheduleLibrary(request);
		await library.clear();
		await use(library);
		await library.clear();
	},
	statusPage: ({ page }, use) => use(statusPage(page)),
});

export { expect } from "@playwright/test";
