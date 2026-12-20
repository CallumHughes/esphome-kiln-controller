import { clockPrecision } from "./schedule-plot";

/**
 * Formats times `seconds` after `startedAt` (Unix seconds) in the browser's
 * locale and time zone. Includes the date when the span from `startedAt`
 * to `duration` crosses midnight.
 */
export function localTimeFormatter(startedAt: number, duration: number) {
	const start = new Date(startedAt * 1000);
	const finish = new Date((startedAt + duration) * 1000);
	const overnight = start.toDateString() !== finish.toDateString();
	const precision = clockPrecision(duration);
	const options: Intl.DateTimeFormatOptions = {
		hour: "2-digit",
		minute: "2-digit",
		second: precision <= 1 ? "2-digit" : undefined,
		fractionalSecondDigits: precision < 1 ? 2 : undefined,
	};
	const time = new Intl.DateTimeFormat(undefined, options);
	const dated = overnight
		? new Intl.DateTimeFormat(undefined, {
				...options,
				day: "numeric",
				month: "short",
			})
		: time;
	const at = (seconds: number) => (startedAt + seconds) * 1000;
	return {
		/** A full time, with the date on spans that cross midnight. */
		full: (seconds: number) => dated.format(at(seconds)),
		/** An axis label: the date only where the day changes. */
		tick: (seconds: number, previous?: number) =>
			previous === undefined ||
			new Date(at(previous)).toDateString() !==
				new Date(at(seconds)).toDateString()
				? dated.format(at(seconds))
				: time.format(at(seconds)),
	};
}
