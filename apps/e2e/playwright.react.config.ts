import { defineConfig, devices } from "@playwright/test";
import { SIMULATOR_URL } from "./servers";
import type { KilnOptions } from "./tests/fixtures";

const baseURL = "http://127.0.0.1:4182";
export default defineConfig<KilnOptions>({
	testDir: "./tests/react",
	workers: 1,
	forbidOnly: Boolean(process.env.CI),
	use: { baseURL, simulatorUrl: null, trace: "retain-on-failure" },
	projects: [
		{ name: "desktop", use: devices["Desktop Chrome"] },
		{ name: "mobile", use: devices["Pixel 7"] },
	],
	webServer: [
		{
			command: "pnpm --filter simulator exec tsx src/index.ts --memory",
			url: `${SIMULATOR_URL}/kiln/state`,
			env: { PORT: new URL(SIMULATOR_URL).port },
		},
		{
			command: "vite preview --config preview.config.ts --port 4182",
			url: baseURL,
			env: { KILN_URL: SIMULATOR_URL, REACT_PREVIEW: "1" },
		},
	],
});
