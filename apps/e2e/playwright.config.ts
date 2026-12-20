import { defineConfig, devices } from "@playwright/test";
import {
	SIMULATOR_URL,
	UI_PORT,
	UNREACHABLE_KILN_URL,
	UNREACHABLE_UI_PORT,
} from "./servers";

// `pnpm e2e` builds apps/web first; the previews only serve the existing dist/.
// Two previews of the same build run at once on purpose, hence --bypass-lock.
const preview = (port: number, kilnUrl: string) => ({
	command: `vite preview --config preview.config.ts --port ${port} --bypass-lock`,
	url: `http://127.0.0.1:${port}`,
	env: { KILN_URL: kilnUrl },
});

const unreachable = /kiln-unreachable\.spec\.ts/u;
export default defineConfig({
	testDir: "./tests",
	workers: 1,
	forbidOnly: Boolean(process.env.CI),
	use: {
		baseURL: `http://127.0.0.1:${UI_PORT}`,
		trace: "retain-on-failure",
	},
	projects: [
		{
			name: "desktop",
			testIgnore: unreachable,
			use: devices["Desktop Chrome"],
		},
		{ name: "mobile", testIgnore: unreachable, use: devices["Pixel 7"] },
		{
			name: "kiln-unreachable",
			testMatch: unreachable,
			use: {
				...devices["Pixel 7"],
				baseURL: `http://127.0.0.1:${UNREACHABLE_UI_PORT}`,
			},
		},
	],
	webServer: [
		{
			command: "pnpm --filter simulator exec tsx src/index.ts --memory",
			url: `${SIMULATOR_URL}/kiln/state`,
			// Status compares the simulator’s firing start time with the browser clock.
			env: { PORT: new URL(SIMULATOR_URL).port, SIM_SPEED: "1" },
		},
		preview(UI_PORT, SIMULATOR_URL),
		// A second preview of the same build, proxied to a port nothing listens on.
		preview(UNREACHABLE_UI_PORT, UNREACHABLE_KILN_URL),
	],
});
