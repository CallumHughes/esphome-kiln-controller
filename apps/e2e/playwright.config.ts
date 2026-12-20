import { defineConfig, devices } from "@playwright/test";
import {
	SIM_SPEED,
	SIMULATOR_URL,
	UI_PORT,
	UNREACHABLE_KILN_URL,
	UNREACHABLE_UI_PORT,
} from "./servers";
import type { KilnOptions } from "./tests/fixtures";

// `pnpm e2e:svelte` builds apps/web first; this only serves the existing dist/.
// Two previews of apps/web run at once on purpose, hence --bypass-lock.
const preview = (port: number, kilnUrl: string, name: string) => ({
	name,
	command: `vite preview --config preview.config.ts --port ${port} --bypass-lock`,
	url: `http://127.0.0.1:${port}/`,
	env: { KILN_URL: kilnUrl },
	reuseExistingServer: false,
});

export default defineConfig<KilnOptions>({
	testDir: "./tests/specs",
	// One simulated kiln is shared by every test, so run them one at a time.
	fullyParallel: false,
	workers: 1,
	forbidOnly: Boolean(process.env.CI),
	retries: process.env.CI ? 1 : 0,
	reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
	use: {
		...devices["Desktop Chrome"],
		trace: "retain-on-failure",
	},
	projects: [
		{
			name: "simulator",
			testIgnore: /kiln-unreachable\.spec\.ts/u,
			use: { baseURL: `http://127.0.0.1:${UI_PORT}/` },
			webServer: [
				{
					name: "Simulator",
					command: "pnpm --filter simulator exec tsx src/index.ts --memory",
					url: `${SIMULATOR_URL}/kiln/state`,
					env: {
						PORT: new URL(SIMULATOR_URL).port,
						SIM_SPEED: String(SIM_SPEED),
					},
					reuseExistingServer: false,
				},
				preview(UI_PORT, SIMULATOR_URL, "UI"),
			],
		},
		{
			name: "kiln-unreachable",
			testMatch: /kiln-unreachable\.spec\.ts/u,
			use: {
				baseURL: `http://127.0.0.1:${UNREACHABLE_UI_PORT}/`,
				simulatorUrl: null,
			},
			webServer: [
				preview(UNREACHABLE_UI_PORT, UNREACHABLE_KILN_URL, "Unreachable UI"),
			],
		},
	],
});
