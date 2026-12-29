// The simulator's HTTP API against packages/contract: shapes, fixtures,
// reasons and the status codes the device can actually send.
import { readdirSync, readFileSync } from "node:fs";
import {
	ERROR_REASONS,
	ErrorResponse,
	FiringRecord,
	KilnState,
	OkResponse,
	ScheduleRequest,
} from "@esphome-kiln-controller/contract";
import { stepsHash } from "@esphome-kiln-controller/contract/steps-hash";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { READING_TIMEOUT, SimulatedKiln } from "../src/kiln";
import { Event } from "../src/schedule-runner";

const fixtureDir = new URL(
	"../../../packages/contract/fixtures/",
	import.meta.url
);
function fixtures(dir: string): [string, unknown][] {
	const url = new URL(`${dir}/`, fixtureDir);
	return readdirSync(url)
		.filter((f) => f.endsWith(".json"))
		.sort()
		.map((f) => [f, JSON.parse(readFileSync(new URL(f, url), "utf8"))]);
}
function fixture(path: string): unknown {
	return JSON.parse(readFileSync(new URL(path, fixtureDir), "utf8"));
}

const NOW = 1_766_000_000;
const RUNNING_RECORD =
	/^\{"id":1,"schedule":\{"name":"Drying","steps":\[\[600,100,1\]\]\},"started_at":1766000000,"start_temperature":20,"outcome":null,"ended_at":null,"peak_temperature":null,"interval_s":60,"samples":\[20,[\d.]+,[\d.]+\],"cooling":null,"more":false\}$/u;

function setup(options: { temperature?: number } = {}) {
	const kiln = new SimulatedKiln({ now: () => NOW, ...options });
	const app = createApp(kiln);
	const getState = async () => {
		const res = await app.request("/kiln/state");
		if (res.status !== 200) {
			throw new Error(`GET /kiln/state returned ${res.status}`);
		}
		return KilnState.parse(await res.json());
	};
	const post = (path: string, body?: unknown, init: RequestInit = {}) =>
		app.request(path, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body),
			...init,
		});
	return { kiln, app, getState, post };
}

describe("GET /kiln/state", () => {
	it("idle matches the contract, with a CORS header and no ETag", async () => {
		const { app } = setup({ temperature: 21.25 });
		const res = await app.request("/kiln/state");
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toBe("application/json");
		expect(res.headers.get("ETag")).toBeNull();
		expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
		expect(await res.json()).toEqual(fixture("state/idle.json"));
	});

	it("saves over 1 KiB per poll during and after a 100-step firing", async () => {
		const { app, post } = setup();
		const name = "Long";
		const steps = Array.from({ length: 100 }, () => [100, 900, 10]);
		const full = JSON.stringify({ name, steps });
		const compact = JSON.stringify({ name, steps_hash: stepsHash(steps) });
		// `sent` is what the poll has in place of the full schedule
		const checkPoll = async (sent: string) => {
			const body = await (await app.request("/kiln/state")).text();
			expect(body).toContain(sent);
			expect(body).not.toContain('"steps":');
			expect(full.length - sent.length).toBeGreaterThan(1024);
			const record = await app.request("/kiln/firing");
			expect(await record.text()).toContain(full);
		};
		expect(
			(await post("/kiln/schedule", { name, schedule: steps })).status
		).toBe(200);
		await checkPoll(compact);
		expect((await post("/kiln/schedule/cancel")).status).toBe(200);
		await checkPoll(
			`"last_firing":{"id":1,"ended_at":${NOW},"outcome":"cancelled"}`
		);
	});

	it("ignores If-None-Match, as the firmware can't send 304", async () => {
		const { app } = setup();
		const res = await app.request("/kiln/state", {
			headers: { "If-None-Match": "*" },
		});
		expect(res.status).toBe(200);
		KilnState.parse(await res.json());
	});

	it("reports a sensor with no reading as null", async () => {
		const { getState } = setup({ temperature: Number.NaN });
		expect((await getState()).temperature).toBeNull();
	});

	it("refuses a start on an old reading from a silent sensor", async () => {
		const { getState, kiln, post } = setup();
		kiln.sensorSilent = true;
		for (let i = 0; i < READING_TIMEOUT; i += 1) {
			kiln.tick();
		}
		expect(await getState()).toMatchObject({
			opening: { phase: "unknown", valid_for_ms: 0 },
			temperature: null,
		});
		const res = await post("/kiln/schedule", {
			name: "Test",
			schedule: [[100, 600, 0]],
		});
		expect(res.status).toBe(409);
		expect(await res.json()).toMatchObject({
			reason: "temperature sensor not ready",
		});
		expect(kiln.runner.running).toBe(false);
	});

	it("sends other methods a 500, as web_server_idf does for the firmware's 405", async () => {
		const { post } = setup();
		const res = await post("/kiln/state");
		expect(res.status).toBe(500);
		expect(await res.text()).toBe("Method Not Allowed");
	});
});

describe("GET /kiln/firing", () => {
	const DRYING = { name: "Drying", schedule: [[600, 100, 1]] };

	function setupFiring(options: { now?: () => number } = {}) {
		const kiln = new SimulatedKiln({ now: () => NOW, ...options });
		const app = createApp(kiln);
		const start = () =>
			app.request("/kiln/schedule", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(DRYING),
			});
		const get = async (query = "") => {
			const res = await app.request(`/kiln/firing${query}`);
			if (res.status !== 200) {
				throw new Error(`GET /kiln/firing${query} returned ${res.status}`);
			}
			return FiringRecord.parse(await res.json());
		};
		const run = (ticks: number) => {
			for (let i = 0; i < ticks; i += 1) {
				kiln.tick();
			}
		};
		const finish = () => {
			while (kiln.runner.running) {
				kiln.tick();
			}
		};
		return { kiln, app, start, get, run, finish };
	}

	// Everything but the trace: the same on every page and after a reboot.
	const details = (record: FiringRecord) => ({
		id: record.id,
		schedule: record.schedule,
		started_at: record.started_at,
		start_temperature: record.start_temperature,
		outcome: record.outcome,
		ended_at: record.ended_at,
		peak_temperature: record.peak_temperature,
	});
	// how a firing ended, all null until it has
	const NOT_ENDED = { outcome: null, ended_at: null, peak_temperature: null };

	// Exponents let a small request expand when the kiln writes integer steps.
	// The name's length then sets the room left to the byte.
	async function startLargeSchedule(nameLength: number) {
		const rig = setupFiring();
		const name = "x".repeat(nameLength);
		const steps = Array.from({ length: 257 }, () => "[1e3,1e3,1e4]");
		const response = await rig.app.request("/kiln/schedule", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: `{"name":"${name}","schedule":[${steps.join(",")}]}`,
		});
		return { ...rig, startStatus: response.status };
	}

	it("refuses even a short record without room for 60 samples", async () => {
		const { app, startStatus } = await startLargeSchedule(18);
		expect(startStatus).toBe(200);
		const response = await app.request("/kiln/firing");
		expect(response.status).toBe(500);
		expect(await response.text()).toBe("Schedule too long");
	});

	it("pages across firing and cooling at the 60-sample minimum", async () => {
		const { run, kiln, get, startStatus } = await startLargeSchedule(17);
		expect(startStatus).toBe(200);
		run(59 * 60 - 1);
		kiln.cancel();
		run(125);
		const first = await get();
		expect(first.samples).toHaveLength(59);
		expect(first.cooling?.samples).toHaveLength(1);
		expect(first.more).toBe(true);
		const last = await get("?since=60");
		expect(last.cooling?.samples).toHaveLength(1);
		expect(last.more).toBe(false);
		expect(first.outcome).toBe("cancelled");
		expect(details(last)).toEqual(details(first));
	});

	it("is a 404 before any firing", async () => {
		const { app } = setupFiring();
		const res = await app.request("/kiln/firing");
		expect(res.status).toBe(404);
		expect(res.headers.get("Cache-Control")).toBe("no-store");
		expect(await res.json()).toEqual(fixture("response/firing-none.json"));
	});

	it.each([
		"",
		"-1",
		"1.0",
		"1e3",
		"%205",
		"%2B5",
		"0x1",
		"abc",
		"null",
		"2?x",
	])("refuses since=%s", async (since) => {
		const { app, start } = setupFiring();
		const url = `/kiln/firing?since=${since}`;
		// checked before whether there's a firing
		expect((await app.request(url)).status).toBe(422);
		await start();
		const res = await app.request(url);
		expect(res.status).toBe(422);
		expect(res.headers.get("Cache-Control")).toBe("no-store");
		expect(await res.json()).toEqual(fixture("response/firing-since.json"));
	});

	it("takes since without = as absent, as ESPHome does", async () => {
		const { app, start, run, get } = setupFiring();
		expect((await app.request("/kiln/firing?since")).status).toBe(404);
		await start();
		run(121);
		const record = await get();
		expect(await get("?since")).toEqual(record);
		expect(await get("?x=1&since")).toEqual(record);
		expect((await get("?x=1&since=%32")).samples).toHaveLength(1);
	});

	it("pages through a long record", async () => {
		const { kiln, app, run, finish, get } = setupFiring();
		await app.request("/kiln/schedule", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name: "long", schedule: [[100, 900, 600]] }),
		});
		finish();
		run(10 * 3600);
		// asks again from the samples received for as long as there are more
		const readFrom = async (since: number): Promise<FiringRecord[]> => {
			const page = await get(`?since=${since}`);
			const received =
				page.samples.length + (page.cooling?.samples.length ?? 0);
			return page.more ? [page, ...(await readFrom(since + received))] : [page];
		};
		const last = kiln.state().last_firing;
		const elapsed = (last?.ended_at ?? 0) - NOW;
		const pages = await readFrom(0);
		for (const page of pages) {
			expect(page).toMatchObject({
				id: last?.id,
				outcome: "completed",
				ended_at: last?.ended_at,
				peak_temperature: pages[0]?.peak_temperature,
				interval_s: 60,
				cooling: { started_after_s: elapsed, interval_s: 120 },
			});
		}
		expect(pages[0]?.peak_temperature).toBeGreaterThanOrEqual(900);
		const samples = pages.flatMap((page) => page.samples);
		const cooling = pages.flatMap((page) => page.cooling?.samples ?? []);
		expect(pages).toHaveLength(3);
		expect(samples).toHaveLength(Math.floor(elapsed / 60) + 1);
		expect(samples[0]).toBe(20);
		expect(samples).not.toContain(null);
		// joined without a gap or a repeat, down to where the cooling stopped
		expect(cooling).toEqual([...cooling].sort((a, b) => Number(b) - Number(a)));
		expect(cooling.at(-1)).toBeLessThanOrEqual(50);
		expect(cooling.at(-2)).toBeGreaterThan(50);
	});

	it("serves the running firing, its keys in the contract's order", async () => {
		const { app, start, run, get } = setupFiring();
		await start();
		run(121);
		const res = await app.request("/kiln/firing");
		expect(res.headers.get("Content-Type")).toBe("application/json");
		expect(res.headers.get("Cache-Control")).toBe("no-store");
		expect(res.headers.get("ETag")).toBeNull();
		const text = await res.text();
		expect(text).toMatch(RUNNING_RECORD);
		const record = FiringRecord.parse(JSON.parse(text));
		expect(await get("?since=0")).toEqual(record);
		expect(await get("?since=002")).toEqual({
			...record,
			samples: record.samples.slice(2),
		});
		expect((await get(`?since=${"9".repeat(400)}`)).samples).toEqual([]);
	});

	it("serves the last firing with its cooling, as /kiln/state reports it", async () => {
		const { kiln, start, run, finish, get } = setupFiring();
		await start();
		finish();
		const last = kiln.state().last_firing;
		run(600);
		const record = await get();
		expect(record).toMatchObject({
			id: last?.id,
			schedule: { name: DRYING.name, steps: DRYING.schedule },
			started_at: NOW,
			outcome: "completed",
			ended_at: last?.ended_at,
			cooling: {
				started_after_s: (last?.ended_at ?? 0) - NOW,
				interval_s: 120,
			},
		});
		const cooling = record.cooling?.samples ?? [];
		expect(cooling).toHaveLength(6);
		const { samples } = record;
		expect(await get(`?since=${samples.length + 2}`)).toMatchObject({
			samples: [],
			cooling: { samples: cooling.slice(2) },
		});
	});

	it.each<[string, (rig: ReturnType<typeof setupFiring>) => void]>([
		["completed", ({ finish }) => finish()],
		["cancelled", ({ kiln }) => kiln.cancel()],
		["fault", ({ kiln }) => kiln.faultShutdown("test")],
	])(
		"says how a %s firing ended, before and after a reboot",
		async (outcome, end) => {
			const rig = setupFiring();
			const { kiln, app, start, run, get } = rig;
			await start();
			run(200);
			expect(await get()).toMatchObject(NOT_ENDED);
			end(rig);
			const endedAt = kiln.now();
			// the tick that completes a firing also moves the clock on
			const expectedEnd = outcome === "completed" ? endedAt - 1 : endedAt;
			const last = { id: 1, ended_at: expectedEnd, outcome };
			const state = KilnState.parse(kiln.state());
			expect(state.last_firing).toEqual(last);

			const res = await app.request("/kiln/firing");
			const body: object = JSON.parse(await res.text());
			expect(Object.keys(body)).toEqual(
				Object.keys(fixture("firing/cooling.json") as object)
			);
			const record = FiringRecord.parse(body);
			expect(record).toMatchObject({
				...last,
				schedule: { name: DRYING.name, steps: DRYING.schedule },
				started_at: NOW,
				start_temperature: 20,
			});
			const highest = Math.max(...record.samples.map(Number));
			expect(record.peak_temperature).toBeGreaterThanOrEqual(highest);

			run(10);
			kiln.powerCut(300);
			expect(KilnState.parse(kiln.state()).last_firing).toEqual(last);
			expect(details(await get())).toEqual(details(record));
		}
	);

	it.each([
		[100, "100"],
		[100.44, "100.4"],
		// just under 20.55 as a float, but the float times 10 rounds to 205.5
		[20.55, "20.6"],
	])("rounds a peak of %s to %s, as the samples are", async (peak, written) => {
		const { kiln, app, start } = setupFiring();
		await start();
		kiln.currentTemperature = Math.fround(peak);
		kiln.cancel();
		const res = await app.request("/kiln/firing");
		expect(await res.text()).toContain(`"peak_temperature":${written},`);
	});

	it("serves an ended firing that has lost its trace", async () => {
		let clock = 0;
		const { kiln, start, run, get } = setupFiring({ now: () => clock });
		await start();
		// Synced too late to say when the firing started, and cut before any of
		// the trace was written.
		clock = NOW;
		run(30);
		kiln.cancel();
		kiln.powerCut(60);
		const record = await get();
		expect(record).toEqual({
			id: 1,
			schedule: { name: DRYING.name, steps: DRYING.schedule },
			started_at: 0,
			start_temperature: 20,
			outcome: "cancelled",
			ended_at: NOW + 30,
			peak_temperature: expect.any(Number),
			interval_s: 60,
			samples: [],
			cooling: null,
			more: false,
		});
		expect(KilnState.parse(kiln.state()).last_firing).toEqual({
			id: 1,
			ended_at: NOW + 30,
			outcome: "cancelled",
		});
	});

	it("is a 404 once /kiln/state drops the last firing", async () => {
		const { kiln, app, start, run, finish } = setupFiring();
		await start();
		finish();
		run(24 * 3600 - 2);
		expect(kiln.state().last_firing).not.toBeNull();
		expect((await app.request("/kiln/firing")).status).toBe(200);
		run(2);
		expect(kiln.state().last_firing).toBeNull();
		expect((await app.request("/kiln/firing")).status).toBe(404);
	});

	it("records a cancelled and a faulted firing's cooling", async () => {
		const { kiln, start, run, get } = setupFiring();
		await start();
		run(200);
		kiln.cancel();
		run(200);
		expect((await get()).cooling?.started_after_s).toBe(200);
		await start();
		expect(await get()).toMatchObject({ id: 2, ...NOT_ENDED, cooling: null });
		run(100);
		kiln.faultShutdown("test");
		run(1);
		expect(await get()).toMatchObject({
			id: 2,
			cooling: { started_after_s: 100 },
		});
	});

	it("serves the interrupted firing, then the resumed one with a gap", async () => {
		const { kiln, app, start, run, get } = setupFiring();
		await app.request("/kiln/schedule", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name: "slow", schedule: [[100, 600, 0]] }),
		});
		run(20 * 60);
		const before = await get();
		expect(before.samples).toHaveLength(20);
		kiln.powerCut(300);
		run(10);
		expect(before).toMatchObject(NOT_ENDED);
		expect(await get()).toEqual({
			...before,
			samples: before.samples.slice(0, 15),
		});
		expect(kiln.resume(1)).toBeUndefined();
		run(60);
		const resumed = await get();
		expect(resumed).toMatchObject(NOT_ENDED);
		const { samples } = resumed;
		expect(samples.slice(0, 15)).toEqual(before.samples.slice(0, 15));
		expect(samples.slice(15, 26)).toEqual(
			Array.from({ length: 11 }, () => null)
		);
		expect(samples[26]).toEqual(expect.any(Number));
		expect(samples).toHaveLength(27);

		kiln.powerCut(60);
		kiln.cancel();
		expect((await app.request("/kiln/firing")).status).toBe(404);
		expect((await start()).status).toBe(200);
		expect((await get()).samples).toHaveLength(1);
	});

	it("records without a synced clock, but not across a power cut", async () => {
		const { kiln, app, start, finish, run, get } = setupFiring({
			now: () => 0,
		});
		await start();
		finish();
		run(121);
		const record = await get();
		expect(record).toMatchObject({
			started_at: 0,
			outcome: "completed",
			ended_at: 0,
			peak_temperature: expect.any(Number),
		});
		expect(record.cooling?.samples).toHaveLength(2);
		kiln.powerCut(0);
		expect((await app.request("/kiln/firing")).status).toBe(404);
	});

	it.each(["POST", "OPTIONS", "DELETE"])(
		"sends %s a 500, as for /kiln/state",
		async (method) => {
			const { app } = setupFiring();
			const res = await app.request("/kiln/firing", { method });
			expect(res.status).toBe(500);
			expect(await res.text()).toBe("Method Not Allowed");
		}
	);
});

describe("POST /kiln/schedule", () => {
	it.each(fixtures("schedule-request"))("accepts %s", async (_, request) => {
		const { post, getState, kiln } = setup({ temperature: 20.4 });
		const res = await post("/kiln/schedule", request);
		expect(res.status).toBe(200);
		expect(OkResponse.parse(await res.json())).toEqual(
			fixture("response/ok.json")
		);
		const r = ScheduleRequest.parse(request);
		expect(await getState()).toEqual({
			id: 1,
			running: true,
			step: 0,
			started_at: NOW,
			start_temperature: 20,
			temperature: 20.4,
			target_temperature: 20.4,
			schedule: { name: r.name, steps_hash: stepsHash(r.schedule) },
			last_firing: null,
			opening: null,
			recovery: null,
		});
		expect(kiln.mode).toBe("OFF");
		expect(kiln.pendingModeChange).toBe(true);
	});

	it.each(
		fixtures("schedule-error") as [
			string,
			{ request: unknown; response: unknown },
		][]
	)(
		"rejects %s with the firmware's reason",
		async (_, { request, response }) => {
			const { post } = setup();
			const res = await post("/kiln/schedule", request);
			expect(res.status).toBe(422);
			expect(ErrorResponse.parse(await res.json())).toEqual(response);
		}
	);

	it("a rejected request leaves the running schedule alone", async () => {
		const { post, getState } = setup();
		await post("/kiln/schedule", fixture("schedule-request/bisque.json"));
		const before = await getState();
		const res = await post("/kiln/schedule", {
			name: "bad",
			schedule: [[0, 100, 0]],
		});
		expect(res.status).toBe(422);
		expect(await getState()).toEqual(before);
	});

	describe("while a schedule is running", () => {
		const other = { name: "glaze", schedule: [[150, 1000, 10]] };

		it("refuses a valid schedule with 409 and leaves the firing alone", async () => {
			const { post, getState, kiln } = setup();
			await post("/kiln/schedule", fixture("schedule-request/bisque.json"));
			for (let i = 0; i < 10; i += 1) {
				kiln.tick();
			}
			const before = await getState();
			const res = await post("/kiln/schedule", other);
			expect(res.status).toBe(409);
			expect(ErrorResponse.parse(await res.json())).toEqual(
				fixture("response/schedule-running.json")
			);
			expect(await getState()).toEqual(before);
			expect(kiln.mode).toBe("HEAT");
		});

		it("gives an invalid schedule its validation reason first", async () => {
			const { post } = setup();
			await post("/kiln/schedule", fixture("schedule-request/bisque.json"));
			const res = await post("/kiln/schedule", {
				name: "bad",
				schedule: [[0, 100, 0]],
			});
			expect(res.status).toBe(422);
		});

		it("accepts a schedule again once the firing is cancelled", async () => {
			const { post, getState } = setup();
			await post("/kiln/schedule", fixture("schedule-request/bisque.json"));
			await post("/kiln/schedule/cancel");
			const res = await post("/kiln/schedule", other);
			expect(res.status).toBe(200);
			expect((await getState()).schedule.name).toBe("glaze");
		});
	});

	it("rejects every request while the sensor has no reading", async () => {
		const { post } = setup({ temperature: Number.NaN });
		const res = await post(
			"/kiln/schedule",
			fixture("schedule-request/bisque.json")
		);
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual(fixture("response/sensor-not-ready.json"));
	});

	describe("bodies the firmware never sees whole", () => {
		const invalid = fixture("response/invalid-body.json");

		it("no body", async () => {
			const { post } = setup();
			const res = await post("/kiln/schedule");
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual(invalid);
		});

		it("4096 bytes or more", async () => {
			const { post } = setup();
			const res = await post("/kiln/schedule", {
				name: "x".repeat(4096),
				schedule: [[100, 600, 0]],
			});
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual(invalid);
		});

		it("a form body, which web_server_idf parses as a query", async () => {
			const { post } = setup();
			const res = await post(
				"/kiln/schedule",
				fixture("schedule-request/bisque.json"),
				{ headers: { "Content-Type": "application/x-www-form-urlencoded" } }
			);
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual(invalid);
		});
	});

	it("text that isn't JSON gets the missing-key reason", async () => {
		const { app } = setup();
		const res = await app.request("/kiln/schedule", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: "{not json",
		});
		expect(res.status).toBe(422);
		expect(await res.json()).toEqual({
			status: "error",
			reason: "missing name or schedule key in JSON",
		});
	});
});

describe("POST /kiln/schedule/cancel", () => {
	it("resets the state and switches the heater off on the next tick", async () => {
		const { post, getState, kiln } = setup();
		await post("/kiln/schedule", fixture("schedule-request/bisque.json"));
		for (let i = 0; i < 10; i += 1) {
			kiln.tick();
		}
		expect(kiln.mode).toBe("HEAT");

		const res = await post("/kiln/schedule/cancel");
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual(fixture("response/ok.json"));
		const state = await getState();
		expect(state).toMatchObject({
			running: false,
			step: 0,
			started_at: 0,
			target_temperature: 0,
			schedule: { name: "", steps_hash: 0 },
		});
		expect(kiln.mode).toBe("HEAT");
		kiln.tick();
		expect(kiln.mode).toBe("OFF");
	});
});

describe("recovery after a power cut", () => {
	// a firing interrupted mid-hold, awaiting review
	async function interrupted(seconds = 120) {
		const env = setup();
		await env.post("/kiln/schedule", {
			name: "quick",
			schedule: [
				[9999, 60, 10],
				[600, 40, 0],
			],
		});
		while (
			env.kiln.runner.remainingHold < 0 ||
			env.kiln.runner.remainingHold > 400
		) {
			env.kiln.tick();
		}
		const res = await env.app.request("/sim/power-cut", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ outage_seconds: seconds }),
		});
		if (res.status !== 200) {
			throw new Error(`POST /sim/power-cut returned ${res.status}`);
		}
		return env;
	}

	it("reports the interrupted firing with the heater off", async () => {
		const { getState, kiln } = await interrupted();
		const state = await getState();
		expect(state).toMatchObject({
			id: 0,
			running: false,
			start_temperature: 0,
			target_temperature: 0,
			schedule: { name: "", steps_hash: 0 },
		});
		expect(state.recovery).toMatchObject({
			id: 1,
			schedule: {
				name: "quick",
				steps: [
					[9999, 60, 10],
					[600, 40, 0],
				],
			},
			started_at: NOW,
			start_temperature: 20,
			checkpoint: { step: 0, phase: "hold", saved_at: expect.any(Number) },
			reset_reason: "power_on",
			eligible: true,
			reasons: [],
		});
		const { checkpoint, offline_seconds } = state.recovery ?? {};
		expect(checkpoint?.hold_remaining).toBeGreaterThanOrEqual(400);
		expect(offline_seconds).toBeGreaterThanOrEqual(120);
		expect(kiln.mode).toBe("OFF");
	});

	it("keeps the heater off during review, whatever asks for heat", async () => {
		const { kiln } = await interrupted();
		kiln.mode = "HEAT";
		kiln.tick();
		expect(kiln.mode).toBe("OFF");
	});

	it("refuses a new firing until the interrupted one is resumed or discarded", async () => {
		const { post } = await interrupted();
		const res = await post(
			"/kiln/schedule",
			fixture("schedule-request/bisque.json")
		);
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual(fixture("response/recovery-pending.json"));
	});

	it("resumes the firing it was asked to, after the pending-mode countdown", async () => {
		const { post, getState, kiln } = await interrupted();
		const before = await getState();
		const stale = await post("/kiln/recovery/resume", { id: 2 });
		expect(stale.status).toBe(409);
		expect(await stale.json()).toEqual(
			fixture("response/recovery-changed.json")
		);

		const res = await post("/kiln/recovery/resume", {
			id: before.recovery?.id,
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual(fixture("response/ok.json"));
		const state = await getState();
		expect(state).toMatchObject({
			// the id the recovery had
			id: before.recovery?.id,
			running: true,
			step: 0,
			started_at: NOW,
			start_temperature: 20,
			recovery: null,
		});
		// the setpoint starts from where the kiln cooled to
		expect(state.target_temperature).toBe(state.temperature);
		kiln.tick();
		kiln.tick();
		expect(kiln.mode).toBe("OFF");
		kiln.tick();
		expect(kiln.mode).toBe("HEAT");

		const again = await post("/kiln/recovery/resume", {
			id: before.recovery?.id,
		});
		expect(again.status).toBe(409);
		expect(await again.json()).toEqual(fixture("response/recovery-none.json"));
	});

	it("refuses to resume after too long an outage", async () => {
		const { post, getState } = await interrupted(2 * 3600);
		const { recovery } = await getState();
		expect(recovery?.eligible).toBe(false);
		expect(recovery?.reasons).toEqual(["outage_too_long"]);
		const res = await post("/kiln/recovery/resume", { id: recovery?.id });
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual(
			fixture("response/recovery-unavailable.json")
		);
	});

	it("cancel discards the interrupted firing", async () => {
		const { post, getState } = await interrupted();
		expect((await post("/kiln/schedule/cancel")).status).toBe(200);
		expect((await getState()).recovery).toBeNull();
		expect(
			(await post("/kiln/schedule", fixture("schedule-request/bisque.json")))
				.status
		).toBe(200);
	});

	it.each([
		["a missing body", undefined, 400, "invalid-body.json"],
		["no id", {}, 422, undefined],
		["an id that isn't a whole number", { id: 1.5 }, 422, undefined],
	])("answers %s", async (_, body, status, response) => {
		const { post } = await interrupted();
		const res = await post("/kiln/recovery/resume", body);
		expect(res.status).toBe(status);
		expect(await res.json()).toEqual(
			response
				? fixture(`response/${response}`)
				: { status: "error", reason: ERROR_REASONS.recoveryId }
		);
	});

	it("with nothing interrupted, a resume is refused", async () => {
		const { post } = setup();
		const res = await post("/kiln/recovery/resume", { id: 1 });
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual(fixture("response/recovery-none.json"));
	});

	it("rejects a power cut it can't simulate", async () => {
		const { app } = setup();
		const res = await app.request("/sim/power-cut", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ outage_seconds: -1 }),
		});
		expect(res.status).toBe(400);
	});

	it("matches the contract through the resumed firing to its end", async () => {
		const { getState, post, kiln } = await interrupted();
		const id = (await getState()).recovery?.id;
		expect((await post("/kiln/recovery/resume", { id })).status).toBe(200);
		// getState() parses each state with the contract's KilnState
		expect((await getState()).running).toBe(true);
		for (let i = 0; i < 4 * 3600 && kiln.runner.running; i += 1) {
			kiln.tick();
		}
		expect(await getState()).toMatchObject({ running: false, recovery: null });
	});
});

describe("routing and CORS", () => {
	it.each(["/kiln/schedule", "/kiln/schedule/cancel", "/kiln/recovery/resume"])(
		"answers the preflight for %s with 204",
		async (path) => {
			const { app } = setup();
			const res = await app.request(path, { method: "OPTIONS" });
			expect(res.status).toBe(204);
			expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
			expect(res.headers.get("Access-Control-Allow-Methods")).toBe(
				"OPTIONS, POST"
			);
			expect(res.headers.get("Access-Control-Allow-Headers")).toBe("*");
			expect(res.headers.get("Access-Control-Max-Age")).toBe("86400");
		}
	);

	it("an unknown /kiln/ path is a 404", async () => {
		const { app } = setup();
		const res = await app.request("/kiln/nope");
		expect(res.status).toBe(404);
		expect(await res.text()).toBe("Not Found");
	});
});

describe("a firing through the simulator", () => {
	it("heats after the pending-mode countdown, follows the schedule and switches off", async () => {
		const { post, getState, kiln } = setup();
		await post("/kiln/schedule", {
			name: "quick",
			schedule: [
				[600, 100, 1],
				[600, 60, 0],
			],
		});
		// two ticks of countdown, then the mode change, as on the device
		kiln.tick();
		kiln.tick();
		expect(kiln.mode).toBe("OFF");
		kiln.tick();
		expect(kiln.mode).toBe("HEAT");

		const events: Event[] = [];
		// Stop each simulated minute to validate the HTTP state before ticking again.
		function* states() {
			for (
				let ticks = 1;
				kiln.runner.running && ticks <= 4 * 3600;
				ticks += 1
			) {
				const event = kiln.tick();
				if (event !== Event.NONE) {
					events.push(event);
				}
				if (ticks % 60 === 0) {
					yield getState();
				}
			}
		}
		for await (const sample of states()) {
			expect(sample.running).toBe(kiln.runner.running);
		}
		expect(events).toEqual([
			Event.HOLD_STARTED,
			Event.STEP_ADVANCED,
			Event.STEP_ADVANCED,
			Event.FINISHED,
		]);
		expect(kiln.mode).toBe("OFF");
		const state = await getState();
		expect(state.running).toBe(false);
		expect(state.start_temperature).toBe(20);
		// cools back towards the room with the heater off
		const hot = kiln.currentTemperature;
		for (let i = 0; i < 600; i += 1) {
			kiln.tick();
		}
		expect(kiln.currentTemperature).toBeLessThan(hot);
	});
});

describe("opening status", () => {
	it("keeps cooling after cancellation, including across reboot, until the reading reaches the threshold", async () => {
		const { kiln, getState, post } = setup({ temperature: 100 });
		kiln.startSchedule("Bisque", [[100, 600, 1]]);
		for (let i = 0; i < 4; i += 1) {
			kiln.tick();
		}
		await post("/kiln/schedule/cancel");
		expect((await getState()).opening?.phase).toBe("unknown");
		kiln.tick();
		expect(kiln.mode).toBe("OFF");
		const last = (await getState()).last_firing;
		expect(last).toEqual({ id: 1, ended_at: NOW + 4, outcome: "cancelled" });
		const details = {
			...last,
			schedule: { name: "Bisque", steps: [[100, 600, 1]] },
			started_at: NOW,
			start_temperature: 100,
		};
		expect(kiln.firingRecord(0)).toMatchObject(details);
		kiln.powerCut(60);
		expect((await getState()).last_firing).toEqual(last);
		expect(kiln.firingRecord(0)).toMatchObject(details);
		expect((await getState()).opening?.phase).toBe("cooling");
		for (let i = 0; i < 5000; i += 1) {
			kiln.tick();
		}
		expect(kiln.mode).toBe("OFF");
		expect((await getState()).opening).toMatchObject({
			phase: "ready",
			valid_for_ms: 30_000,
		});
		kiln.currentTemperature = Number.NaN;
		expect((await getState()).opening?.phase).toBe("unknown");
		kiln.currentTemperature = 51;
		expect((await getState()).opening?.phase).toBe("cooling");
		kiln.startSchedule("Next", [[200, 500, 0]]);
		expect(await getState()).toMatchObject({
			running: true,
			opening: null,
			last_firing: null,
		});
	});

	it("expires at 24 hours without hiding a hot kiln", () => {
		const kiln = new SimulatedKiln({ readyTemperature: 45, temperature: 45 });
		kiln.startSchedule("Test", [[100, 45, 0]]);
		for (let i = 0; i < 10; i += 1) {
			kiln.tick();
		}
		expect(kiln.state().last_firing?.outcome).toBe("completed");
		const end = kiln.state().last_firing?.ended_at ?? 0;
		kiln.powerCut(86_399 - (kiln.now() - end));
		kiln.currentTemperature = 45;
		expect(kiln.state().opening?.phase).toBe("ready");
		kiln.tick();
		expect(kiln.state()).toMatchObject({
			last_firing: null,
			opening: { phase: "idle" },
		});
		kiln.currentTemperature = 46;
		expect(kiln.state().opening?.phase).toBe("cooling");
	});

	it("uses uptime after a fault with no NTP and hides undated records on reboot", () => {
		const kiln = new SimulatedKiln({ now: () => 0 });
		kiln.startSchedule("Test", [[100, 600, 0]]);
		kiln.currentTemperature = Number.NaN;
		kiln.faultShutdown("sensor");
		expect(kiln.state()).toMatchObject({
			last_firing: { id: 1, ended_at: 0, outcome: "fault" },
			opening: { phase: "unknown", valid_for_ms: 0 },
		});
		expect(kiln.firingRecord(0)).toMatchObject({
			id: 1,
			schedule: { name: "Test", steps: [[100, 600, 0]] },
			started_at: 0,
			ended_at: 0,
			outcome: "fault",
		});
		kiln.powerCut(0);
		expect(kiln.state().last_firing).toBeNull();
	});
});
