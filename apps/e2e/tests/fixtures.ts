// The one place specs get `test` and `expect` from. The suite is small, so the
// fixtures hand out plain helper functions rather than page-object classes.
import type { ScheduleStep } from "@esphome-kiln-controller/contract";
import { ScheduleLibrary } from "@esphome-kiln-controller/contract";
import type { APIRequestContext, Page } from "@playwright/test";
import { test as base } from "@playwright/test";
import { SIMULATOR_URL } from "../servers";

export interface KilnOptions {
	// The simulator's own URL, for resetting it around each test. null for a
	// project with no simulator.
	simulatorUrl: string | null;
}

const STEP_FIELDS = ["ramp", "target", "hold"] as const;

function scheduleEditor(page: Page) {
	return {
		goto: () => page.goto("/#/"),

		// Creates a schedule in the editor and fills in its steps.
		async create(name: string, steps: ScheduleStep[]) {
			await page.getByRole("button", { name: "Create schedule" }).click();
			await page.getByPlaceholder("Schedule name").fill(name);
			await page.getByRole("button", { name: "Save schedule name" }).click();
			for (const [index, step] of steps.entries()) {
				// a new schedule starts with one empty step
				if (index > 0) {
					// biome-ignore lint/performance/noAwaitInLoops: UI steps run in order
					await page.getByRole("button", { name: "New step" }).click();
				}
				for (const [i, field] of STEP_FIELDS.entries()) {
					// biome-ignore lint/performance/noAwaitInLoops: UI steps run in order
					await page.getByLabel(`Step ${index} ${field}`).fill(String(step[i]));
				}
			}
		},

		// Sends the selected schedule to the kiln and confirms.
		async upload() {
			await page.getByRole("button", { name: "Upload schedule" }).click();
			await page
				.getByRole("dialog")
				.getByRole("button", { name: "Confirm" })
				.click();
		},
	};
}

function statusPage(page: Page) {
	return {
		// through the navbar, as a user gets there after uploading
		open: () => page.getByRole("link", { name: "Status", exact: true }).click(),
		goto: () => page.goto("/#/status"),

		async stop() {
			await page.getByRole("button", { name: "Stop schedule" }).click();
			await page
				.getByRole("dialog")
				.getByRole("button", { name: "Confirm" })
				.click();
		},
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
	resetKiln: undefined;
	scheduleEditor: ReturnType<typeof scheduleEditor>;
	scheduleLibrary: ReturnType<typeof scheduleLibrary>;
	statusPage: ReturnType<typeof statusPage>;
}

export const test = base.extend<Fixtures & KilnOptions>({
	simulatorUrl: [SIMULATOR_URL, { option: true }],

	// Every test starts and ends with the kiln idle, whatever the last one left.
	resetKiln: [
		async ({ request, simulatorUrl }, use) => {
			const cancel = async () => {
				if (simulatorUrl) {
					const res = await request.post(
						`${simulatorUrl}/kiln/schedule/cancel`
					);
					if (!res.ok()) {
						throw new Error(`Could not reset the simulator: ${res.status()}`);
					}
				}
			};
			await cancel();
			await use(undefined);
			await cancel();
		},
		{ auto: true },
	],

	scheduleEditor: ({ page }, use) => use(scheduleEditor(page)),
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
