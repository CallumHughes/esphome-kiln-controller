import { defineConfig, devices } from "@playwright/test";
import type { KilnOptions } from "./tests/fixtures";

// `pnpm e2e` builds apps/web first. There are no webServers: each worker starts
// its own simulator and preview of that build (tests/fixtures.ts), so tests
// run in parallel, each worker's one at a time.
const unreachable = /kiln-unreachable\.spec\.ts/u;
export default defineConfig<object, KilnOptions>({
	testDir: "./tests",
	fullyParallel: true,
	// GitHub's runners have 4 vCPUs. The tests mostly wait on the browser, so
	// one worker each. Locally Playwright's default (half the cores) applies.
	workers: process.env.CI ? 4 : undefined,
	forbidOnly: Boolean(process.env.CI),
	// Per-test times in CI logs, and the HTML report as an artifact.
	reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
	use: {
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
			use: { ...devices["Pixel 7"], kiln: "unreachable" },
		},
	],
});
