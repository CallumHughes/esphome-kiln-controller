import { z } from "zod";
import { schemas } from "../src/index.ts";

// Draft-07: the most widely supported draft, including by C++ validators
// such as nlohmann/json-schema-validator (for the firmware check, #4).
// Requests are exported as what a client may send (io: "input"), which leaves
// extra keys open as the firmware does; responses as what the device sends.
// Refinements (e.g. KilnState's running/steps rule) are not representable and
// are left out; the zod schemas and the fixtures test cover them.
export function jsonSchemas(): Record<string, string> {
	const files: Record<string, string> = {};
	for (const [name, schema] of Object.entries(schemas)) {
		const json = z.toJSONSchema(schema, {
			target: "draft-07",
			io: name === "ScheduleRequest" ? "input" : "output",
		});
		files[`${name}.json`] =
			`${JSON.stringify({ title: name, ...json }, null, "\t")}\n`;
	}
	return files;
}
