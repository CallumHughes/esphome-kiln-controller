import { stepsHash } from "@esphome-kiln-controller/contract/steps-hash";
import recorded from "../../../packages/contract/fixtures/firing/cooling.json" with {
	type: "json",
};
import cooling from "../../../packages/contract/fixtures/state/last-cooling.json" with {
	type: "json",
};

/**
 * Answers for `/kiln/state` and `/kiln/firing` from a kiln cooling at 90 °C/h.
 * The simulator runs in real time here, so its own rate would take 8 minutes.
 */
export const coolingAt90 = {
	state: {
		...cooling,
		last_firing: {
			...cooling.last_firing,
			id: recorded.id,
			schedule: {
				name: recorded.schedule.name,
				steps_hash: stepsHash(recorded.schedule.steps),
			},
			started_at: recorded.started_at,
		},
	},
	record: {
		...recorded,
		cooling: {
			...recorded.cooling,
			samples: [536, 533, 530, 527, 524, 521, 518, 515],
		},
	},
};
