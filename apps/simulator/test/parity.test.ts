// The TS port of ScheduleRunner is tested with the C++ tests' scenarios. This
// checks every TEST_CASE and SUBCASE in the C++ files has a test of the same
// name in its TS port, so a scenario added on one side shows up on the other.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const repo = new URL("../../../", import.meta.url);

const ports = {
	"firmware/test/unit/schedule_runner_test.cpp":
		"apps/simulator/test/schedule-runner.test.ts",
	"firmware/test/simulation/firing_simulation_test.cpp":
		"apps/simulator/test/firing-simulation.test.ts",
};

function read(path: string) {
	return readFileSync(new URL(path, repo), "utf8");
}

describe.each(Object.entries(ports))("%s", (cpp, ts) => {
	const names = [...read(cpp).matchAll(/\b(?:TEST_CASE|SUBCASE)\("(.+?)"\)/g)]
		.map((m) => m[1] as string)
		.map((name) => name.replaceAll('\\"', '"'));

	it("has cases", () => {
		expect(names.length).toBeGreaterThan(0);
	});

	it(`is ported, case for case, in ${ts}`, () => {
		const port = read(ts);
		const missing = names.filter((name) => !port.includes(`"${name}"`));
		expect(missing).toEqual([]);
	});
});
