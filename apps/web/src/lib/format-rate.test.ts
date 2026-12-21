import { expect, test } from "vitest";
import { formatRate } from "./format-rate";

test.each([
	[60, 60, "60 °C/h"],
	[100, 60, "100 °C/h"],
	[99.999_999_9, 60, "100 °C/h"],
	[38.71, 60, "39 °C/h"],
	[9999, 150, "9999 °C/h"],
	[7.25, 15, "7.3 °C/h"],
	[1, 15, "1 °C/h"],
	// Never zero.
	[0.1, 15, "0.1 °C/h"],
	[100 / 2260, 15, "less than 0.1 °C/h"],
	// Halfway between columns, where the slower one is used, and either side.
	[37.5, 15, "37.5 °C/h"],
	[37.4, 15, "37 °C/h"],
	[37.6, 60, "38 °C/h"],
	[105, 60, "105 °C/h"],
	[105.04, 150, "105.04 °C/h"],
	[105.4, 150, "105.4 °C/h"],
] as const)("shows %s °C/h in the %s column as %s", (rate, column, text) => {
	expect(formatRate(rate, column)).toBe(text);
});
