import { serve } from "@hono/node-server";
import { createApp } from "./app";
import { startClock } from "./clock";
import { ENV } from "./env.server";
import { SimulatedKiln } from "./kiln";

const kiln = new SimulatedKiln();
kiln.onLog((level, message) => console.log(`[${level}] ${message}`));

const app = createApp(kiln);

startClock(kiln, ENV.SIM_SPEED);

serve({ fetch: app.fetch, port: ENV.PORT }, (info) => {
	console.log(
		`Kiln simulator on http://localhost:${info.port}/ at ${ENV.SIM_SPEED}x speed`,
	);
});
