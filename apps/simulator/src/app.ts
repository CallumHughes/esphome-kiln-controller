// The device's HTTP API, as the browser sees it: the /kiln/* endpoints of
// kiln_api_http.cpp plus what ESPHome's web_server_idf does around them.
//
// - Paths, JSON shapes, reason strings and limits come from packages/contract.
// - web_server_idf only sends 200/204/400/401/404/409/422; anything else
//   goes out as 500. So the firmware's 405s arrive as 500 and there is never a
//   304 (the ETag header is sent, If-None-Match is ignored).
// - web_server_base adds `Access-Control-Allow-Origin: *` to every response.
import { ReadableStream, WritableStream } from "node:stream/web";
import {
	ERROR_REASONS,
	LIBRARY_ERRORS,
	ScheduleRequest,
	scheduleRequestError,
} from "@esphome-kiln-controller/contract";
import type { Context } from "hono";
import { Hono } from "hono";
import type { SSEMessage } from "hono/streaming";
import { streamSSE } from "hono/streaming";
import type { LogLevel, SimulatedKiln } from "./kiln";
import { LOG_TAG } from "./kiln";
import { ScheduleLibrary } from "./library";

// largest schedule request body accepted, in bytes (exclusive)
const MAX_BODY_SIZE = 4096;

// The firmware writes these bodies as literal strings (json_contract.cpp).
const OK_RESPONSE = '{"status": "ok"}';
const errorResponse = (reason: string) =>
	`{"status": "error", "reason": "${reason}"}`;

// ESPHome's colour codes per level, as kiln-app.svelte parses them
const LOG_COLOURS: Record<LogLevel, string> = {
	E: "\x1b[1;31m",
	W: "\x1b[0;33m",
	I: "\x1b[0;32m",
	D: "\x1b[0;36m",
};

// One /events `log` line in ESPHome's format: colour, [L][tag:line]: message, reset.
// The simulator has no source lines, so it reports line 0.
export function formatLogLine(level: LogLevel, message: string): string {
	return `${LOG_COLOURS[level]}[${level}][${LOG_TAG}:0]: ${message}\x1b[0m`;
}

// how often /events sends `ping`, like web_server.cpp
const PING_INTERVAL_MS = 10_000;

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
		c.header("ETag", `"${kiln.stateEtag}"`);
		return json(c, JSON.stringify(kiln.state()), 200);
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

	app.all("/kiln/*", (c) => c.text("Not Found", 404));

	// ESPHome's event source. kiln-app.svelte only reads `log` events, so this
	// sends the simulator's log lines and a periodic `ping`, nothing else.
	app.get("/events", (c) =>
		streamSSE(c, async (stream) => {
			// Pipe events in order, waiting for each write before starting the next.
			const events = new ReadableStream<SSEMessage>({
				start(controller) {
					const ping = () =>
						controller.enqueue({
							event: "ping",
							data: JSON.stringify({ uptime: Math.floor(process.uptime()) }),
						});
					ping();
					const timer = setInterval(ping, PING_INTERVAL_MS);
					const unsubscribe = kiln.onLog((level, message) => {
						controller.enqueue({
							event: "log",
							data: formatLogLine(level, message),
						});
					});
					stream.onAbort(() => {
						clearInterval(timer);
						unsubscribe();
						controller.close();
					});
				},
			});
			await events.pipeTo(
				new WritableStream({
					write: (message) => stream.writeSSE(message),
				})
			);
		})
	);

	app.get("/", (c) =>
		c.text(
			"Kiln simulator. The API is under /kiln/ (state, schedules, schedule, schedule/cancel) and logs are at /events."
		)
	);

	return app;
}
