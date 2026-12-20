import { KilnState } from "@esphome-kiln-controller/contract";
import { expect, test } from "vitest";
import idle from "../../../../packages/contract/fixtures/state/idle.json";
import eligible from "../../../../packages/contract/fixtures/state/recovery-eligible-hold.json";
import { firingIdentity } from "./kiln-state";

const interrupted = KilnState.parse(eligible);
const recovery = interrupted.recovery as NonNullable<KilnState["recovery"]>;
const checkpoint = recovery.checkpoint as NonNullable<
	typeof recovery.checkpoint
>;
const identity = firingIdentity(interrupted);

test("tells an interrupted firing apart from idle", () => {
	expect(identity).not.toBe(firingIdentity(KilnState.parse(idle)));
});

test("keeps an interrupted firing's identity while it waits for review", () => {
	expect(
		firingIdentity({
			...interrupted,
			temperature: 900,
			recovery: {
				...recovery,
				eligible: false,
				reasons: ["outage_too_long"],
				offline_seconds: 9000,
			},
		})
	).toBe(identity);
});

test.each([
	["another firing", { ...recovery, id: 8 }],
	[
		"the same firing, resumed and interrupted again",
		{ ...recovery, checkpoint: { ...checkpoint, saved_at: 1_797_640_000 } },
	],
])("changes identity for %s", (_, next) => {
	expect(firingIdentity({ ...interrupted, recovery: next })).not.toBe(identity);
});
