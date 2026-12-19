import { SavedSchedule } from "@esphome-kiln-controller/contract";
import { expect, test } from "../fixtures";

test("a saved schedule survives clearing browser storage and is shared with a second browser", async ({
	page,
	browser,
	baseURL,
}) => {
	await page.goto("/");
	const sample = { name: "Shared bisque", schedule: [[100, 900, 20]] };
	// The reset fixture queues OFF for the next simulator tick.
	const create = () =>
		page.evaluate(async (data) => {
			const response = await fetch("/kiln/schedules", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(data),
			});
			return response.json();
		}, sample);
	let saved: unknown;
	await expect
		.poll(async () => {
			saved = await create();
			return SavedSchedule.safeParse(saved).success;
		})
		.toBe(true);
	const entry = SavedSchedule.parse(saved);
	const second = await browser.newContext({ baseURL });
	try {
		await page.evaluate(() => localStorage.clear());
		await page.reload();
		const other = await second.newPage();
		await other.goto("/");
		for (const client of [page, other]) {
			// biome-ignore lint/performance/noAwaitInLoops: verify each isolated context
			const read = await client.evaluate(
				async (id) => (await fetch(`/kiln/schedules/${id}`)).json(),
				entry.id
			);
			expect(read).toEqual({ ...sample, id: entry.id, revision: 1 });
		}
	} finally {
		await second.close();
		await page.request.post(`/kiln/schedules/${entry.id}/delete`, {
			data: { revision: entry.revision },
		});
	}
});
