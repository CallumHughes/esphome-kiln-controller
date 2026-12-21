// The device's HTTP API, as the browser sees it: the /kiln/* endpoints of
// kiln_api_http.cpp plus what ESPHome's web_server_idf does around them.
//
// - Paths, JSON shapes, reason strings and limits come from packages/contract.
// - web_server_idf only sends 200/204/400/401/404/409/422; anything else
//   goes out as 500. So the firmware's 405s arrive as 500. /kiln/state sends
//   no ETag and never 304.
// - web_server_base adds `Access-Control-Allow-Origin: *` to every response.
import type { FiringRecord } from "@esphome-kiln-controller/contract";
import {
	ERROR_REASONS,
	LIBRARY_ERRORS,
	RESET_REASONS,
	ResumeRequest,
	ScheduleRequest,
	scheduleRequestError,
} from "@esphome-kiln-controller/contract";
import type { Context } from "hono";
import { Hono } from "hono";
import type { SimulatedKiln } from "./kiln";
import { ScheduleLibrary } from "./library";

// largest schedule request body accepted, in bytes (exclusive)
const MAX_BODY_SIZE = 4096;
const WHOLE_NUMBER = /^[0-9]+$/u;

// The firmware writes these bodies as literal strings (json_contract.cpp).
const OK_RESPONSE = '{"status": "ok"}';
const errorResponse = (reason: string) =>
	`{"status": "error", "reason": "${reason}"}`;

// Mirror fit_firing_page() in json_contract.cpp. Reserve the headers and
// fixed fields, then allow eight bytes per sample even on the last page.
function fitFiringPage(record: FiringRecord) {
	const scheduleBytes = Buffer.byteLength(JSON.stringify(record.schedule));
	const limit = Math.floor((5760 - 256 - 280 - scheduleBytes) / 8);
	if (limit < 60) {
		return false;
	}
	const { samples, cooling } = record;
	if (samples.length + (cooling?.samples.length ?? 0) > limit) {
		record.more = true;
		samples.splice(limit);
		cooling?.samples.splice(limit - samples.length);
	}
	return true;
}

function methodNotAllowed(c: Context) {
	// 405 in kiln_api_http.cpp, which web_server_idf can't send
	return c.text("Method Not Allowed", 500);
}

function corsPreflight(c: Context) {
	c.header("Access-Control-Allow-Methods", "OPTIONS, POST");
	c.header("Access-Control-Allow-Headers", "*");
	c.header("Access-Control-Max-Age", "86400");
	return c.body(null, 204);
}

// `since` as ESPHome reads it: a key without "=" isn't there at all, though
// `since=` is there and empty.
function sinceParam(url: string): string | null {
	const start = url.indexOf("?");
	const query = start < 0 ? "" : url.slice(start + 1);
	const pair = query.split("&").find((p) => p.startsWith("since="));
	return new URLSearchParams(pair).get("since");
}

const json = (c: Context, body: string, status: 200 | 400 | 404 | 409 | 422) =>
	c.body(body, status, { "Content-Type": "application/json" });

// web_server_idf hands the body to handleBody() for any content type except
// form-urlencoded and multipart; without a Content-Type it parses it as a form.
function bodyDelivered(contentType: string | undefined): boolean {
	if (!contentType) {
		return false;
	}
	const type = contentType.toLowerCase();
	return !(
		type.includes("application/x-www-form-urlencoded") ||
		type.includes("multipart/form-data")
	);
}

export function createApp(
	kiln: SimulatedKiln,
	library = new ScheduleLibrary()
): Hono {
	const app = new Hono();

	app.use(async (c, next) => {
		c.header("Access-Control-Allow-Origin", "*");
		await next();
	});

	app.all("/kiln/state", (c) => {
		if (c.req.method !== "GET") {
			return methodNotAllowed(c);
		}
		return json(c, JSON.stringify(kiln.state()), 200);
	});

	app.all("/kiln/firing", (c) => {
		if (c.req.method !== "GET") {
			return methodNotAllowed(c);
		}
		c.header("Cache-Control", "no-store");
		// plain decimal digits only: "", "-1", "1.0" and "1e3" are refused
		const since = sinceParam(c.req.url) ?? "0";
		if (!WHOLE_NUMBER.test(since)) {
			return json(c, errorResponse(ERROR_REASONS.firingSince), 422);
		}
		const record = kiln.firingRecord(Number(since));
		if (!record) {
			return json(c, errorResponse(ERROR_REASONS.firingNone), 404);
		}
		return fitFiringPage(record)
			? json(c, JSON.stringify(record), 200)
			: c.text("Schedule too long", 500);
	});

	// Same order as the firmware's library_request: busy, then storage, then
	// the body. Any mode but OFF leaves the heater enabled, even idle at the
	// setpoint.
	const libraryWriteRefusal = () => {
		if (kiln.runner.running || kiln.pendingModeChange || kiln.mode !== "OFF") {
			return LIBRARY_ERRORS.busy;
		}
		return library.ready ? undefined : LIBRARY_ERRORS.storage;
	};

	const libraryRoute = async (c: Context, remove = false) => {
		const id = c.req.param("id");
		if (c.req.method === "OPTIONS") {
			return corsPreflight(c);
		}
		c.header("Cache-Control", "no-store");
		if (c.req.method === "GET" && !remove) {
			const result = library.read(id);
			return json(c, JSON.stringify(result.body), result.status);
		}
		if (c.req.method !== "POST") {
			return methodNotAllowed(c);
		}
		const body = bodyDelivered(c.req.header("Content-Type"))
			? await c.req.text()
			: "";
		const refusal = libraryWriteRefusal();
		if (refusal) {
			return json(c, errorResponse(refusal), 409);
		}
		if (body === "" || Buffer.byteLength(body) >= MAX_BODY_SIZE) {
			return json(c, errorResponse(ERROR_REASONS.invalidBody), 400);
		}
		let input: unknown;
		try {
			input = JSON.parse(body);
		} catch {
			return json(c, errorResponse(ERROR_REASONS.invalidBody), 400);
		}
		const result = library.save(id, remove, input);
		if (remove && result.status === 200) {
			return json(c, OK_RESPONSE, 200);
		}
		return json(c, JSON.stringify(result.body), result.status);
	};
	app.all("/kiln/schedules", (c) => libraryRoute(c));
	app.all("/kiln/schedules/:id", (c) => libraryRoute(c));
	app.all("/kiln/schedules/:id/delete", (c) => libraryRoute(c, true));

	app.all("/kiln/schedule", async (c) => {
		if (c.req.method === "OPTIONS") {
			return corsPreflight(c);
		}
		if (c.req.method !== "POST") {
			return methodNotAllowed(c);
		}
		if (Number.isNaN(kiln.currentTemperature)) {
			return json(c, errorResponse(ERROR_REASONS.sensorNotReady), 409);
		}

		const body = bodyDelivered(c.req.header("Content-Type"))
			? await c.req.text()
			: "";
		if (body === "" || Buffer.byteLength(body) >= MAX_BODY_SIZE) {
			return json(c, errorResponse(ERROR_REASONS.invalidBody), 400);
		}
		kiln.log("D", `Received body: ${body}`);

		let parsed: unknown;
		try {
			parsed = JSON.parse(body);
		} catch {
			// body that isn't JSON at all gets the missing-key reason
			return json(c, errorResponse(ERROR_REASONS.missingKey), 422);
		}
		// Checked in the firmware's order with its reasons. A rejected request
		// leaves any running schedule untouched.
		const reason = scheduleRequestError(parsed);
		if (reason !== undefined) {
			return json(c, errorResponse(reason), 422);
		}
		// Never replace a running firing: the client must cancel it first.
		if (kiln.runner.running) {
			return json(c, errorResponse(ERROR_REASONS.scheduleRunning), 409);
		}
		// An interrupted firing must be resumed or discarded first.
		if (kiln.recoveryPending) {
			return json(c, errorResponse(ERROR_REASONS.recoveryPending), 409);
		}
		const request = ScheduleRequest.parse(parsed);
		kiln.startSchedule(request.name, request.schedule);
		return json(c, OK_RESPONSE, 200);
	});

	app.all("/kiln/schedule/cancel", (c) => {
		if (c.req.method === "OPTIONS") {
			return corsPreflight(c);
		}
		if (c.req.method !== "POST") {
			return methodNotAllowed(c);
		}
		kiln.cancel();
		return json(c, OK_RESPONSE, 200);
	});

	app.all("/kiln/recovery/resume", async (c) => {
		if (c.req.method === "OPTIONS") {
			return corsPreflight(c);
		}
		if (c.req.method !== "POST") {
			return methodNotAllowed(c);
		}
		const body = bodyDelivered(c.req.header("Content-Type"))
			? await c.req.text()
			: "";
		if (body === "" || Buffer.byteLength(body) >= MAX_BODY_SIZE) {
			return json(c, errorResponse(ERROR_REASONS.invalidBody), 400);
		}
		let parsed: unknown;
		try {
			parsed = JSON.parse(body);
		} catch {
			parsed = undefined;
		}
		const request = ResumeRequest.safeParse(parsed);
		if (!request.success) {
			return json(c, errorResponse(ERROR_REASONS.recoveryId), 422);
		}
		const refusal = kiln.resume(request.data.id);
		if (refusal) {
			return json(c, errorResponse(refusal), 409);
		}
		return json(c, OK_RESPONSE, 200);
	});

	app.all("/kiln/*", (c) => c.text("Not Found", 404));

	// Simulator only, not part of the device's API: cut the power for
	// `outage_seconds` (default 60), then boot with `reset_reason`.
	app.post("/sim/power-cut", async (c) => {
		let input: { outage_seconds?: unknown; reset_reason?: unknown } = {};
		try {
			input = (await c.req.json()) ?? {};
		} catch {
			input = {};
		}
		const seconds = input.outage_seconds ?? 60;
		const reason = input.reset_reason ?? "power_on";
		if (
			!Number.isSafeInteger(seconds) ||
			(seconds as number) < 0 ||
			(seconds as number) > 7 * 24 * 3600 ||
			!RESET_REASONS.includes(reason as (typeof RESET_REASONS)[number])
		) {
			return c.text(
				`outage_seconds must be 0 to 604800 and reset_reason one of ${RESET_REASONS.join(", ")}`,
				400
			);
		}
		kiln.powerCut(seconds as number, reason as (typeof RESET_REASONS)[number]);
		return c.json({ status: "ok" });
	});

	app.get("/", (c) =>
		c.text(
			"Kiln simulator. The API is under /kiln/ (state, firing, schedules, schedule, schedule/cancel, recovery/resume). POST /sim/power-cut {outage_seconds, reset_reason} simulates a power cut."
		)
	);

	return app;
}
