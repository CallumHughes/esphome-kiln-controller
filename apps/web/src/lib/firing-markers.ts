import type { Endpoint } from "./schedule-plot";

// Reference temperatures for a planned firing (#64). For information only.

export interface Inversion {
	readonly approximate: boolean;
	readonly id: "cristobalite" | "quartz";
	readonly name: string;
	readonly source: string;
	/** °C */
	readonly temperature: number;
}

export const INVERSIONS: readonly Inversion[] = [
	{
		id: "cristobalite",
		name: "Cristobalite inversion",
		temperature: 220,
		approximate: true,
		source:
			"https://ceramicartsnetwork.org/daily/article/quartz-inversion-and-other-important-stages-of-firing-pottery/",
	},
	{
		id: "quartz",
		name: "Quartz inversion",
		temperature: 573,
		approximate: false,
		source: "https://digitalfire.com/glossary/quartz+inversion",
	},
];

/** °C/h over the last 100 °C: the chart's columns, slowest first. */
export const CONE_RATES = [15, 60, 150] as const;
export type ConeRate = (typeof CONE_RATES)[number];

/** Temperatures in °C by rate. Null where the chart gives none. */
export interface ConeRow extends Readonly<Record<ConeRate, number | null>> {
	/** Not a number: "06" and "6" are different cones. */
	readonly cone: string;
}

export const CONE_SOURCE = {
	title: "Orton Pyrometric Cones, Cone Numbers 022-12",
	url: "https://www.ortonceramic.com/_files/ugd/7c9d79_655ff5f02f474711ad75e37f7f5bd03b.pdf",
	coneType: "Self Supporting Cones, Regular (SSB)",
} as const;

export const CONE_GUIDANCE_URL =
	"https://www.ortonceramic.com/pyrometric-cones";

/** Coolest first. */
export const CONES: readonly ConeRow[] = [
	{ cone: "022", 15: null, 60: 586, 150: 590 },
	{ cone: "021", 15: null, 60: 600, 150: 617 },
	{ cone: "020", 15: null, 60: 626, 150: 638 },
	{ cone: "019", 15: 656, 60: 678, 150: 695 },
	{ cone: "018", 15: 686, 60: 715, 150: 734 },
	{ cone: "017", 15: 705, 60: 738, 150: 763 },
	{ cone: "016", 15: 742, 60: 772, 150: 796 },
	{ cone: "015", 15: 750, 60: 791, 150: 818 },
	{ cone: "014", 15: 757, 60: 807, 150: 838 },
	{ cone: "013", 15: 807, 60: 837, 150: 861 },
	{ cone: "012", 15: 843, 60: 861, 150: 882 },
	{ cone: "011", 15: 857, 60: 875, 150: 894 },
	{ cone: "010", 15: 891, 60: 903, 150: 915 },
	{ cone: "09", 15: 907, 60: 920, 150: 930 },
	{ cone: "08", 15: 922, 60: 942, 150: 956 },
	{ cone: "07", 15: 962, 60: 976, 150: 987 },
	{ cone: "06", 15: 981, 60: 998, 150: 1013 },
	{ cone: "05½", 15: 1004, 60: 1015, 150: 1025 },
	{ cone: "05", 15: 1021, 60: 1031, 150: 1044 },
	{ cone: "04", 15: 1046, 60: 1063, 150: 1077 },
	{ cone: "03", 15: 1071, 60: 1086, 150: 1104 },
	{ cone: "02", 15: 1078, 60: 1102, 150: 1122 },
	{ cone: "01", 15: 1093, 60: 1119, 150: 1138 },
	{ cone: "1", 15: 1109, 60: 1137, 150: 1154 },
	{ cone: "2", 15: 1112, 60: 1142, 150: 1164 },
	{ cone: "3", 15: 1115, 60: 1152, 150: 1170 },
	{ cone: "4", 15: 1141, 60: 1162, 150: 1183 },
	{ cone: "5", 15: 1159, 60: 1186, 150: 1207 },
	{ cone: "5½", 15: 1167, 60: 1203, 150: 1225 },
	{ cone: "6", 15: 1185, 60: 1222, 150: 1243 },
	{ cone: "7", 15: 1201, 60: 1239, 150: 1257 },
	{ cone: "8", 15: 1211, 60: 1249, 150: 1271 },
	{ cone: "9", 15: 1224, 60: 1260, 150: 1280 },
	{ cone: "10", 15: 1251, 60: 1285, 150: 1305 },
	{ cone: "11", 15: 1272, 60: 1294, 150: 1315 },
	{ cone: "12", 15: 1285, 60: 1306, 150: 1326 },
];

/** °C. The final climb that the chart's rates are measured over. */
const FINAL_CLIMB = 100;
/** °C. A peak further than this beyond its column's ends gets no cone. */
export const CHART_MARGIN = 15;
/** Times are sums of fractions, so an exact tie can be off by a hair. */
const ROUNDING = 1e-6;

/** The inversions between the plan's lowest and highest points, inclusive. */
export function inversionsInRange(
	points: readonly Endpoint[]
): readonly Inversion[] {
	const temperatures = points.map((point) => point.temperature);
	const lowest = Math.min(...temperatures);
	const highest = Math.max(...temperatures);
	return INVERSIONS.filter(
		({ temperature }) => temperature >= lowest && temperature <= highest
	);
}

export interface NearestCone {
	/** °C/h. The chart column used. */
	readonly columnRate: ConeRate;
	readonly cone: string;
	/** °C/h over the plan's last 100 °C, pauses included. Unrounded. */
	readonly finalRate: number;
	/** The plan holds at its peak. That only settles a tie between two cones. */
	readonly holdsAtPeak: boolean;
	/** °C. The plan's highest temperature. */
	readonly peak: number;
	/** °C. The cone's temperature in the chart, not the plan's. */
	readonly temperature: number;
}

/** The plan's rate in °C/h over the last 100 °C up to its first peak. */
function finalClimbRate(points: readonly Endpoint[], peak: number) {
	const base = peak - FINAL_CLIMB;
	const climb = points.slice(
		0,
		points.findIndex((point) => point.temperature === peak) + 1
	);
	// Everything after this point is above the base, so the climb passes it here.
	const index = climb.findLastIndex((point) => point.temperature <= base);
	const from = climb[index];
	const to = climb[index + 1];
	const arrival = climb.at(-1);
	if (!(from && to && arrival)) {
		return null;
	}
	const passed =
		from.seconds +
		((base - from.temperature) / (to.temperature - from.temperature)) *
			(to.seconds - from.seconds);
	return (FINAL_CLIMB * 3600) / (arrival.seconds - passed);
}

/** The item nearest `target`, or the first of a tie. */
function nearest<T>(
	items: readonly T[],
	target: number,
	value: (item: T) => number
) {
	let best: T | undefined;
	let bestDistance = Number.POSITIVE_INFINITY;
	for (const item of items) {
		const distance = Math.abs(value(item) - target);
		if (distance < bestDistance - ROUNDING) {
			best = item;
			bestDistance = distance;
		}
	}
	return best;
}

/**
 * The cone whose chart temperature is nearest the plan's peak, in the column
 * nearest its final rate. Null if the plan doesn't climb a full 100 °C to its
 * peak, or the peak is off the chart. It isn't a prediction: a hold at the
 * peak only settles a tie between two cones, in favour of the hotter.
 */
export function nearestCone(points: readonly Endpoint[]): NearestCone | null {
	const peak = Math.max(...points.map((point) => point.temperature));
	const finalRate = finalClimbRate(points, peak);
	if (finalRate === null) {
		return null;
	}
	const columnRate = nearest(CONE_RATES, finalRate, (rate) => rate);
	if (columnRate === undefined) {
		return null;
	}
	const column = CONES.flatMap((row) => {
		const temperature = row[columnRate];
		return temperature === null ? [] : [{ cone: row.cone, temperature }];
	});
	const holdsAtPeak = points.some(
		(point) => point.phase === "Hold end" && point.temperature === peak
	);
	// Halfway between two cones, a hold's extra heat work favours the hotter.
	const match = nearest(
		holdsAtPeak ? column.toReversed() : column,
		peak,
		(entry) => entry.temperature
	);
	const [coolest] = column;
	const hottest = column.at(-1);
	// The margin is for the column's ends only: cones can be 50 °C apart.
	if (
		!(match && coolest && hottest) ||
		peak < coolest.temperature - CHART_MARGIN ||
		peak > hottest.temperature + CHART_MARGIN
	) {
		return null;
	}
	return {
		...match,
		columnRate,
		peak,
		finalRate,
		holdsAtPeak,
	};
}
