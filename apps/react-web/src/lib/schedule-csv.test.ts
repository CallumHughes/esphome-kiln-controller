import { expect, test } from "vitest";
import { parseScheduleCsv } from "./schedule-csv";
import { LIBRARY_LIMITS } from "./schedule-library";
import { toSchedule } from "./step-draft";

test.each(["", "ramp,target,hold\n", '\uFEFF\r\n"Ramp", TARGET ,Hold\r\n'])(
	"accepts optional header %j",
	(header) => {
		const steps = parseScheduleCsv(
			`${header} "100",600, 0\r\n\r\n150,950,"15"\n`
		);
		expect(toSchedule(steps)).toEqual([
			[100, 600, 0],
			[150, 950, 15],
		]);
		expect(steps[0]?.key).not.toBe(steps[1]?.key);
	}
);

test("preserves invalid cells for editing without guessing the first row is a header", () => {
	expect(parseScheduleCsv('"slow, ""low""",1e3,')[0]).toMatchObject({
		ramp: 'slow, "low"',
		target: "1e3",
		hold: "",
	});
});

test.each(["", " \n", "ramp,target,hold\n"])(
	"rejects empty schedules %j",
	(text) => {
		expect(() => parseScheduleCsv(text)).toThrow("at least one step");
	}
);

test.each(["1,2", "1,2,3,", '"1,2,3', '1,2,"3"x', '1,2,3"'])(
	"reports the physical line of malformed input %j",
	(line) => {
		expect(() => parseScheduleCsv(`100,600,0\n\n${line}`)).toThrow("Row 3");
	}
);

test("enforces the step limit without truncating", () => {
	const full = "1,2,3\n".repeat(LIBRARY_LIMITS.steps);
	expect(parseScheduleCsv(full)).toHaveLength(LIBRARY_LIMITS.steps);
	expect(() => parseScheduleCsv(`${full}1,2,3`)).toThrow("up to");
});
