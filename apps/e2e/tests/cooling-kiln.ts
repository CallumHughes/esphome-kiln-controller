import recorded from "../../../packages/contract/fixtures/firing/cooling.json" with {
	type: "json",
};
import cooling from "../../../packages/contract/fixtures/state/last-cooling.json" with {
	type: "json",
};

/**
 * Answers for `/kiln/state` and `/kiln/firing` from a kiln cooling at 90 °C/h.
 * The simulator runs in real time here, so its own rate would take 8 minutes.
 * Both fixtures describe the same firing.
 */
export const coolingAt90 = {
	state: { ...cooling, temperature: 82 },
	record: {
		...recorded,
		cooling: {
			...recorded.cooling,
			// From the firing's end, just below its peak, down to the reading.
			samples: [100, 97, 94, 91, 88, 85, 82],
		},
	},
};
