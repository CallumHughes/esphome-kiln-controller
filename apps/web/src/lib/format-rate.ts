import type { ConeRate } from "./firing-markers";
import { CONE_RATES } from "./firing-markers";

/** Whether `column` is the nearest one, or the slower of a tie. */
function picks(rate: number, column: ConeRate) {
	return CONE_RATES.every((other) => {
		const further = Math.abs(rate - other) - Math.abs(rate - column);
		return other < column ? further > 0 : further >= 0;
	});
}

/**
 * A plan's final rate, as simply as it can be put: whole degrees an hour, or
 * one decimal place under 10. Near the point between two columns it gets as
 * many more as it takes to agree with the column used.
 */
export function formatRate(rate: number, column: ConeRate) {
	if (rate < 0.1) {
		return "less than 0.1 °C/h";
	}
	let places = rate < 10 ? 1 : 0;
	while (places < 6 && !picks(Number(rate.toFixed(places)), column)) {
		places += 1;
	}
	return `${Number(rate.toFixed(places))} °C/h`;
}
