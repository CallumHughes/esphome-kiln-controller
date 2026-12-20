import { ENV } from "./env.server";
import { startSimulator } from "./server";

const { url } = await startSimulator({
	port: ENV.PORT,
	speed: ENV.SIM_SPEED,
	libraryFile: process.argv.includes("--memory")
		? undefined
		: "schedules.db.json",
	onLog: (level, message) => console.log(`[${level}] ${message}`),
});
console.log(`Kiln simulator on ${url}/ at ${ENV.SIM_SPEED}x speed`);
