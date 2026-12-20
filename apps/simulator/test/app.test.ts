// The simulator's HTTP API against packages/contract: shapes, fixtures,
// reasons and the status codes the device can actually send.
import { readdirSync, readFileSync } from "node:fs";
import {
	ErrorResponse,
	KilnState,
	OkResponse,
} from "@esphome-kiln-controller/contract";
import { describe, expect, it } from "vitest";
import { createApp, formatLogLine } from "../src/app";
import { SimulatedKiln } from "../src/kiln";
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

const ETAG = /^"\d+"$/u;
const NOW = 1_766_000_000;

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
	it("idle matches the contract, with an ETag and CORS header", async () => {
		const { app } = setup({ temperature: 21.25 });
		const res = await app.request("/kiln/state");
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toBe("application/json");
		expect(res.headers.get("ETag")).toMatch(ETAG);
		expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
		expect(await res.json()).toEqual(fixture("state/idle.json"));
	});

	it("never answers 304, even when the ETag matches", async () => {
		const { app } = setup();
		const etag = (await app.request("/kiln/state")).headers.get("ETag") ?? "";
		const res = await app.request("/kiln/state", {
			headers: { "If-None-Match": etag },
		});
		expect(res.status).toBe(200);
		KilnState.parse(await res.json());
	});

	it("reports a sensor with no reading as null", async () => {
		const { getState } = setup({ temperature: Number.NaN });
		expect((await getState()).temperature).toBeNull();
	});

	it("sends other methods a 500, as web_server_idf does for the firmware's 405", async () => {
		const { post } = setup();
		const res = await post("/kiln/state");
		expect(res.status).toBe(500);
		expect(await res.text()).toBe("Method Not Allowed");
	});
});

describe("POST /kiln/schedule", () => {
	it.each(fixtures("schedule-request"))("accepts %s", async (_, request) => {
		const { post, getState, kiln } = setup({ temperature: 20.4 });
		const res = await post("/kiln/schedule", request);
		expect(res.status).toBe(200);
		expect(OkResponse.parse(await res.json())).toEqual(
			fixture("response/ok.json")
		);
		const r = request as { name: string; schedule: unknown };
		expect(await getState()).toEqual({
			running: true,
			step: 0,
			started_at: NOW,
			start_temperature: 20,
			temperature: 20.4,
			target_temperature: 20.4,
			schedule: { name: r.name, steps: r.schedule },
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
			schedule: { name: "", steps: [] },
		});
		expect(kiln.mode).toBe("HEAT");
		kiln.tick();
		expect(kiln.mode).toBe("OFF");
	});
});

describe("routing and CORS", () => {
	it.each(["/kiln/schedule", "/kiln/schedule/cancel"])(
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

describe("GET /events", () => {
	it("streams log lines in ESPHome's format", async () => {
		const { app, kiln } = setup();
		const res = await app.request("/events");
		expect(res.headers.get("Content-Type")).toContain("text/event-stream");
		const decoder = new TextDecoder();
		const line = formatLogLine("I", "Starting schedule quick, heating kiln");
		const next = formatLogLine("D", "next message");
		let text = "";
		let sent = false;
		for await (const chunk of res.body as ReadableStream<Uint8Array>) {
			text += decoder.decode(chunk, { stream: true });
			if (!sent && text.includes("event: ping")) {
				sent = true;
				kiln.log("I", "Starting schedule quick, heating kiln");
				kiln.log("D", "next message");
			}
			if (text.includes(`${next}\n\n`)) {
				break;
			}
		}
		expect(text).toContain("event: ping");
		expect(text).toContain(
			`event: log\ndata: ${line}\n\nevent: log\ndata: ${next}\n\n`
		);
	});

	it("formats lines the way kiln-app.svelte splits them", () => {
		// kiln-app.svelte's parsing, from apps/web/src/kiln-app.svelte
		const d = formatLogLine("W", "Hold time remaining: 0h 1m 0s");
		const parts = d.slice(10, d.length - 4).split(":");
		const tag = parts.slice(0, 2).join(":");
		expect(d.slice(0, 7)).toBe("\x1b[0;33m");
		expect(d.slice(7, 10)).toBe("[W]");
		expect(tag).toBe("[kiln_api_0.2.2:0]");
		expect(d.slice(12 + tag.length, d.length - 4)).toBe(
			"Hold time remaining: 0h 1m 0s"
		);
	});
});
