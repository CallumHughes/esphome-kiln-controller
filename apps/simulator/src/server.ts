// Starts a simulated kiln on a port. The entry point (index.ts) runs one for
// `pnpm dev`; the e2e suite starts one in each Playwright worker.
import { serve } from "@hono/node-server";
import { createApp } from "./app";
import { startClock } from "./clock";
import type { LogListener } from "./kiln";
import { SimulatedKiln } from "./kiln";
import { ScheduleLibrary } from "./library";

export interface SimulatorOptions {
	/** Interface to listen on. Omit to listen on all of them. */
	hostname?: string;
	/** Where the schedule library is saved. Omit to keep it in memory. */
	libraryFile?: string;
	onLog?: LogListener;
	/** 0 picks a free port. */
	port: number;
	/** Simulated seconds per real second. */
	speed: number;
}

export interface RunningSimulator {
	close: () => Promise<void>;
	port: number;
	/** Origin, without a trailing slash, such as http://localhost:3000. */
	url: string;
}

export function startSimulator({
	port,
	hostname,
	speed,
	libraryFile,
	onLog,
}: SimulatorOptions): Promise<RunningSimulator> {
	const kiln = new SimulatedKiln();
	if (onLog) {
		kiln.onLog(onLog);
	}
	const app = createApp(kiln, new ScheduleLibrary(libraryFile));
	const stopClock = startClock(kiln, speed);
	return new Promise((resolve, reject) => {
		const server = serve({ fetch: app.fetch, port, hostname }, (info) => {
			resolve({
				url: `http://${hostname ?? "localhost"}:${info.port}`,
				port: info.port,
				close: () =>
					new Promise((closed) => {
						stopClock();
						server.close(() => closed());
					}),
			});
		});
		server.once("error", (error) => {
			stopClock();
			reject(error);
		});
	});
}
