// The one place specs get `test` and `expect` from. The suite is small, so the
// fixtures hand out plain helper functions rather than page-object classes.
import { ScheduleLibrary } from "@esphome-kiln-controller/contract";
import type { APIRequestContext, Page } from "@playwright/test";
import { test as base } from "@playwright/test";

function statusPage(page: Page) {
	return {
		// through the navbar, as a user gets there from Schedules
		open: () => page.getByRole("link", { name: "Status", exact: true }).click(),
		goto: () => page.goto("/#/status"),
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
	scheduleLibrary: ReturnType<typeof scheduleLibrary>;
	statusPage: ReturnType<typeof statusPage>;
}

export const test = base.extend<Fixtures>({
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
