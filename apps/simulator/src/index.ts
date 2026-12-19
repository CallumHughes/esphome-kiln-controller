import { serve } from "@hono/node-server";
import { createApp } from "./app";
import { startClock } from "./clock";
import { ENV } from "./env.server";
import { SimulatedKiln } from "./kiln";
import { ScheduleLibrary } from "./library";

const kiln = new SimulatedKiln();
kiln.onLog((level, message) => console.log(`[${level}] ${message}`));

const library = new ScheduleLibrary(
	process.argv.includes("--memory") ? undefined : "schedules.db.json"
);
const app = createApp(kiln, library);

startClock(kiln, ENV.SIM_SPEED);

serve({ fetch: app.fetch, port: ENV.PORT }, (info) => {
	console.log(
		`Kiln simulator on http://localhost:${info.port}/ at ${ENV.SIM_SPEED}x speed`
	);
});
