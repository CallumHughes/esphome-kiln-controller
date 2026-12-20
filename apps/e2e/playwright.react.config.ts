import { defineConfig, devices } from "@playwright/test";
import {
	SIMULATOR_URL,
	UNREACHABLE_KILN_URL,
	UNREACHABLE_REACT_UI_PORT,
} from "./servers";
import type { KilnOptions } from "./tests/fixtures";

const baseURL = "http://127.0.0.1:4182";
const unreachableURL = `http://127.0.0.1:${UNREACHABLE_REACT_UI_PORT}`;
const unreachable = /kiln-unreachable\.spec\.ts/u;
export default defineConfig<KilnOptions>({
	testDir: "./tests/react",
	workers: 1,
	forbidOnly: Boolean(process.env.CI),
	use: { baseURL, simulatorUrl: null, trace: "retain-on-failure" },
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
			use: { ...devices["Pixel 7"], baseURL: unreachableURL },
		},
	],
	webServer: [
		{
			command: "pnpm --filter simulator exec tsx src/index.ts --memory",
			url: `${SIMULATOR_URL}/kiln/state`,
			env: { PORT: new URL(SIMULATOR_URL).port },
		},
		{
			command:
				"vite preview --config preview.config.ts --port 4182 --bypass-lock",
			url: baseURL,
			env: { KILN_URL: SIMULATOR_URL, REACT_PREVIEW: "1" },
		},
		// A second preview of the same build, proxied to a port nothing listens on.
		{
			command: `vite preview --config preview.config.ts --port ${UNREACHABLE_REACT_UI_PORT} --bypass-lock`,
			url: unreachableURL,
			env: { KILN_URL: UNREACHABLE_KILN_URL, REACT_PREVIEW: "1" },
		},
	],
});
