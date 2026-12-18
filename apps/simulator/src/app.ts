// The device's HTTP API, as the browser sees it: the /kiln/* endpoints of
// kiln_api_http.cpp plus what ESPHome's web_server_idf does around them.
//
// - Paths, JSON shapes, reason strings and limits come from packages/contract.
// - web_server_idf only sends 200/204/400/401/403/404/409/422; anything else
//   goes out as 500. So the firmware's 405s arrive as 500, there is never a
//   304 (the ETag header is sent, If-None-Match is ignored), and errors are
//   500 with {status: "error", reason}.
// - web_server_base adds `Access-Control-Allow-Origin: *` to every response.
import {
	ERROR_REASONS,
	ScheduleRequest,
	scheduleRequestError,
} from "@esphome-kiln-controller/contract";
import { type Context, Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { LOG_TAG, type LogLevel, type SimulatedKiln } from "./kiln";

// largest schedule request body accepted, in bytes (exclusive)
const MAX_BODY_SIZE = 4096;

// The firmware writes these bodies as literal strings (json_contract.cpp).
const OK_RESPONSE = '{"status": "ok"}';
const errorResponse = (reason: string) =>
	`{"status": "error", "reason": "${reason}"}`;

// ESPHome's colour codes per level, as App.svelte parses them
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
	// 200 rather than 204, as on the device
	c.header("Access-Control-Allow-Methods", "OPTIONS, POST");
	c.header("Access-Control-Allow-Headers", "*");
	c.header("Access-Control-Max-Age", "86400");
	return c.text("", 200);
}

const json = (c: Context, body: string, status: 200 | 500) =>
	c.body(body, status, { "Content-Type": "application/json" });

// web_server_idf hands the body to handleBody() for any content type except
// form-urlencoded and multipart; without a Content-Type it parses it as a form.
function bodyDelivered(contentType: string | undefined): boolean {
	if (!contentType) {
		return false;
	}
	const type = contentType.toLowerCase();
	return (
		!type.includes("application/x-www-form-urlencoded") &&
		!type.includes("multipart/form-data")
	);
}

export function createApp(kiln: SimulatedKiln): Hono {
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

	app.all("/kiln/schedule", async (c) => {
		if (c.req.method === "OPTIONS") {
			return corsPreflight(c);
		}
		if (c.req.method !== "POST") {
			return methodNotAllowed(c);
		}
		if (Number.isNaN(kiln.currentTemperature)) {
			return json(c, errorResponse(ERROR_REASONS.sensorNotReady), 500);
		}

		const body = bodyDelivered(c.req.header("Content-Type"))
			? await c.req.text()
			: "";
		if (body === "" || Buffer.byteLength(body) >= MAX_BODY_SIZE) {
			return json(c, errorResponse(ERROR_REASONS.invalidBody), 500);
		}
		kiln.log("D", `Received body: ${body}`);

		let parsed: unknown;
		try {
			parsed = JSON.parse(body);
		} catch {
			// body that isn't JSON at all gets the missing-key reason
			return json(c, errorResponse(ERROR_REASONS.missingKey), 500);
		}
		// Checked in the firmware's order with its reasons. A rejected request
		// leaves any running schedule untouched.
		const reason = scheduleRequestError(parsed);
		if (reason !== undefined) {
			return json(c, errorResponse(reason), 500);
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

	// ESPHome's event source. App.svelte only reads `log` events, so this
	// sends the simulator's log lines and a periodic `ping`, nothing else.
	app.get("/events", (c) =>
		streamSSE(c, async (stream) => {
			const pending: string[] = [];
			let wake: (() => void) | undefined;
			const unsubscribe = kiln.onLog((level, message) => {
				pending.push(formatLogLine(level, message));
				wake?.();
			});
			let closed = false;
			stream.onAbort(() => {
				closed = true;
				unsubscribe();
				wake?.();
			});
			const ping = setInterval(() => wake?.(), PING_INTERVAL_MS);
			let lastPing = 0;
			try {
				while (!closed) {
					if (Date.now() - lastPing >= PING_INTERVAL_MS) {
						lastPing = Date.now();
						await stream.writeSSE({
							event: "ping",
							data: JSON.stringify({ uptime: Math.floor(process.uptime()) }),
						});
					}
					for (let line = pending.shift(); line; line = pending.shift()) {
						await stream.writeSSE({ event: "log", data: line });
					}
					await new Promise<void>((resolve) => {
						wake = resolve;
					});
					wake = undefined;
				}
			} finally {
				clearInterval(ping);
				unsubscribe();
			}
		}),
	);

	app.get("/", (c) =>
		c.text(
			"Kiln simulator. The API is under /kiln/ (state, schedule, schedule/cancel) and logs are at /events.",
		),
	);

	return app;
}
