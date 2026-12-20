import { expect, test } from "vitest";
import { localTimeFormatter } from "./local-time";

const HOUR = 3600;
const time = new Intl.DateTimeFormat(undefined, {
	hour: "2-digit",
	minute: "2-digit",
});
const dated = new Intl.DateTimeFormat(undefined, {
	hour: "2-digit",
	minute: "2-digit",
	day: "numeric",
	month: "short",
});
// Local times, so the day boundary holds in any time zone.
const at = (hour: number) => new Date(2026, 11, 20, hour).getTime() / 1000;

test("gives the time alone when the span ends on the same day", () => {
	const finish = localTimeFormatter(at(9), 9 * HOUR).full(9 * HOUR);
	expect(finish).toBe(time.format(new Date(2026, 11, 20, 18)));
});

test("adds the date when the span crosses midnight", () => {
	const finish = localTimeFormatter(at(20), 9 * HOUR).full(9 * HOUR);
	expect(finish).toBe(dated.format(new Date(2026, 11, 21, 5)));
});
