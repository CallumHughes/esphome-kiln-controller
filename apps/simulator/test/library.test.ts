import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	LIBRARY_ERRORS,
	SavedSchedule,
} from "@esphome-kiln-controller/contract";
import operations from "@esphome-kiln-controller/contract/fixtures/library/operations.json" with {
	type: "json",
};
import { expect, test } from "vitest";
import { createApp } from "../src/app";
import { SimulatedKiln } from "../src/kiln";
import { ScheduleLibrary } from "../src/library";

const root = "/kiln/schedules";
const sample = { name: "Bisque", schedule: [[100, 900, 20]] };
function setup(file?: string) {
	const kiln = new SimulatedKiln();
	const app = createApp(kiln, new ScheduleLibrary(file));
	const post = (path: string, data: unknown) =>
		app.request(root + path, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(data),
		});
	return { kiln, app, post };
}

test("shared operations persist across simulator restarts", async ({
	onTestFinished,
}) => {
	const dir = mkdtempSync(join(tmpdir(), "kiln-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	const file = join(dir, "library.json");
	for (const { path, request, status, response } of operations) {
		const { app, post } = setup(file);
		// biome-ignore lint/performance/noAwaitInLoops: each operation depends on the previous commit
		const result = await (request
			? post(path, request)
			: app.request(root + path));
		expect(result.status).toBe(status);
		expect(await result.json()).toEqual(response);
	}
	writeFileSync(`${file}.tmp`, "interrupted");
	expect((await setup(file).app.request(`${root}/0-2`)).status).toBe(200);
	writeFileSync(file, "broken");
	expect((await setup(file).post("", sample)).status).toBe(409);
	expect(readFileSync(file, "utf8")).toBe("broken");
	expect(
		(await setup(join(dir, "missing", "library")).post("", sample)).status
	).toBe(409);
});

test("two concurrent revisions have one winner", async () => {
	const { post, app } = setup();
	const entry = SavedSchedule.parse(await (await post("", sample)).json());
	const path = `/${entry.id}`;
	const results = await Promise.all(
		["Bisque 1", "Bisque 2"].map((name) => post(path, { ...entry, name }))
	);
	expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
	expect(await (await app.request(root + path)).json()).toEqual(
		await results.find((result) => result.ok)?.json()
	);
});

test("library operations leave idle and active firing state untouched", async () => {
	const { kiln, app, post } = setup();
	const idle = kiln.state();
	expect((await post("", sample)).status).toBe(200);
	expect(kiln.state()).toEqual(idle);
	expect(kiln.pendingModeChange).toBe(false);
	const verify = async () => {
		const state = kiln.state();
		const etag = kiln.stateEtag;
		expect((await app.request(root)).status).toBe(200);
		expect((await app.request(`${root}/0-1`)).status).toBe(200);
		const results = await Promise.all(
			["", "/0-1", "/0-1/delete"].map((path) =>
				post(path, { ...sample, revision: 1 })
			)
		);
		expect(results.map((r) => r.status)).toEqual([409, 409, 409]);
		expect(kiln.state()).toEqual(state);
		expect(kiln.stateEtag).toBe(etag);
	};
	kiln.startSchedule("running", [[100, 900, 10]]);
	await verify();
	for (let tick = 0; tick < 6; tick += 1) {
		kiln.tick();
	}
	await verify();
	kiln.cancel();
	await verify();
	kiln.tick();
	expect((await post("", { ...sample, name: "bisque" })).status).toBe(200);
});

test("full libraries can be edited and deleted slots reused", async () => {
	const { post } = setup();
	const schedule = Array.from({ length: 40 }, () => [9999, 1400, 43_200]);
	const added = await Promise.all(
		Array.from({ length: 20 }, (_, i) =>
			post("", { name: String(i), schedule })
		)
	);
	expect(added.every((r) => r.ok)).toBe(true);
	expect(await (await post("", sample)).json()).toEqual({
		status: "error",
		reason: LIBRARY_ERRORS.full,
	});
	expect(
		(await post("/0-1", { revision: 1, name: "🔥".repeat(16), schedule }))
			.status
	).toBe(200);
	expect((await post("/0-1/delete", { revision: 2 })).status).toBe(200);
	expect((await post("", sample)).status).toBe(200);
});

test("library rejects incomplete, oversized and undelivered requests", async () => {
	const { app } = setup();
	const results = await Promise.all(
		["", "{", " ".repeat(4096), JSON.stringify(sample)].map((body, i) =>
			app.request(root, {
				method: "POST",
				body,
				headers: {
					"Content-Type":
						i === 3 ? "application/x-www-form-urlencoded" : "application/json",
				},
			})
		)
	);
	expect(results.map((r) => r.status)).toEqual([400, 400, 400, 400]);
	expect((await app.request(root, { method: "OPTIONS" })).status).toBe(204);
});

test("library writes are refused whenever the heater is enabled, even idle at setpoint", async () => {
	const { kiln, app, post } = setup();
	expect((await post("", sample)).status).toBe(200);
	// HEAT set from Home Assistant with no schedule running.
	kiln.mode = "HEAT";
	expect(kiln.runner.running).toBe(false);
	const results = await Promise.all(
		["", "/0-1", "/0-1/delete"].map((path) =>
			post(path, { ...sample, name: "Glaze", revision: 1 })
		)
	);
	expect(results.map((result) => result.status)).toEqual([409, 409, 409]);
	for (const body of await Promise.all(results.map((r) => r.json()))) {
		expect(body).toEqual({ status: "error", reason: LIBRARY_ERRORS.busy });
	}
	expect((await app.request(`${root}/0-1`)).status).toBe(200);
	kiln.mode = "OFF";
	expect((await post("/0-1", { ...sample, revision: 1 })).status).toBe(200);
});

test("an unavailable library reports storage before checking the body", async () => {
	const dir = mkdtempSync(join(tmpdir(), "library-"));
	try {
		const file = join(dir, "schedules.db.json");
		writeFileSync(file, "{ damaged");
		const { app, post } = setup(file);
		const empty = await app.request(root, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: "",
		});
		const results = [
			empty,
			await post("", { name: " ", schedule: [] }),
			await post("/0-1", { revision: 1 }),
			await post("/0-1/delete", {}),
			await app.request(root),
		];
		expect(results.map((result) => result.status)).toEqual([
			409, 409, 409, 409, 409,
		]);
		for (const body of await Promise.all(results.map((r) => r.json()))) {
			expect(body).toEqual({
				status: "error",
				reason: LIBRARY_ERRORS.storage,
			});
		}
		expect(readFileSync(file, "utf8")).toBe("{ damaged");
	} finally {
		rmSync(dir, { recursive: true });
	}
});
