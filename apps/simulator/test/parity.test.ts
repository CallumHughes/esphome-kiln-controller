// The TS ports of ScheduleRunner and check_recovery() are tested with the C++
// tests' scenarios. This
// checks every TEST_CASE and SUBCASE in the C++ files has a test of the same
// name in its TS port, so a scenario added on one side shows up on the other.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

const repo = new URL("../../../", import.meta.url);

const ports = {
	"firmware/test/unit/schedule_runner_test.cpp":
		"apps/simulator/test/schedule-runner.test.ts",
	"firmware/test/simulation/firing_simulation_test.cpp":
		"apps/simulator/test/firing-simulation.test.ts",
	"firmware/test/unit/firing_recovery_test.cpp":
		"apps/simulator/test/firing-recovery.test.ts",
};

function read(path: string) {
	return readFileSync(new URL(path, repo), "utf8");
}

describe.each(Object.entries(ports))("%s", (cpp, ts) => {
	const names = [
		...read(cpp).matchAll(/\b(?:TEST_CASE|SUBCASE)\("(?<name>.+?)"\)/gu),
	]
		.map((m) => m.groups?.name as string)
		.map((name) => name.replaceAll('\\"', '"'));

	test("has cases", () => {
		expect(names.length).toBeGreaterThan(0);
	});

	test(`is ported, case for case, in ${ts}`, () => {
		const port = read(ts);
		const missing = names.filter((name) => !port.includes(`"${name}"`));
		expect(missing).toEqual([]);
	});
});
