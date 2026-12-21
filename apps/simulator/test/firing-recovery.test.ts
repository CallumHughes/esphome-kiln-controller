// Port of firmware/test/unit/firing_recovery_test.cpp, case for case and with
// the same names (test/parity.test.ts checks the names).
import { RESET_REASONS } from "@esphome-kiln-controller/contract";
import { describe, expect, it, test } from "vitest";
import type { RecoveryLimits } from "../src/firing-recovery";
import { checkRecovery, DEFAULT_RECOVERY_LIMITS } from "../src/firing-recovery";
import type { FiringProgress, InterruptedFiring } from "../src/firing-store";

const SAVED_AT = 1_797_630_000;

function firing(change: Partial<FiringProgress> = {}): InterruptedFiring {
	return {
		snapshot: {
			id: 1,
			name: "bisque",
			startedAt: 1_797_600_000,
			startTemperature: 21,
			steps: [
				[80, 600, 0],
				[150, 1000, 15],
			],
		},
		progress: {
			id: 1,
			sequence: 1,
			step: 1,
			phase: "hold",
			holdRemaining: 600,
			targetTemperature: 1000,
			temperature: 1000,
			peakTemperature: 1001,
			savedAt: SAVED_AT,
			resumes: 0,
			...change,
		},
	};
}

const limits = DEFAULT_RECOVERY_LIMITS;

test("a short outage with the kiln still hot may resume", () => {
	const check = checkRecovery(firing(), SAVED_AT + 120, 990);
	expect(check.reasons).toEqual([]);
	expect(check.offlineSeconds).toBe(120);
});

describe("each reason to refuse, alone", () => {
	it.each<[string, InterruptedFiring, number, number, string]>([
		[
			"no valid checkpoint",
			{ ...firing(), progress: null },
			SAVED_AT + 60,
			1000,
			"checkpoint_damaged",
		],
		["no reading", firing(), SAVED_AT + 60, Number.NaN, "sensor_not_ready"],
		["the clock isn't synced", firing(), 0, 1000, "time_unavailable"],
		[
			"the checkpoint was saved without a synced clock",
			firing({ savedAt: 0 }),
			SAVED_AT + 60,
			1000,
			"time_unavailable",
		],
		[
			"the clock is behind the checkpoint",
			firing(),
			SAVED_AT - 1,
			1000,
			"time_unavailable",
		],
		[
			"the outage was too long",
			firing(),
			SAVED_AT + limits.maxOutage + 1,
			1000,
			"outage_too_long",
		],
		[
			"the kiln cooled too far",
			firing(),
			SAVED_AT + 60,
			1000 - limits.maxTemperatureDrop - 1,
			"temperature_dropped",
		],
		[
			"the kiln warmed with the heater off",
			firing(),
			SAVED_AT + 60,
			1000 + limits.maxTemperatureRise + 1,
			"temperature_rose",
		],
		[
			"the firing was already resumed",
			firing({ resumes: 1 }),
			SAVED_AT + 60,
			1000,
			"repeated_resets",
		],
	])("%s", (_, interrupted, now, temperature, reason) => {
		expect(checkRecovery(interrupted, now, temperature).reasons).toEqual([
			reason,
		]);
	});
});

test("every reason that applies is reported, in a fixed order", () => {
	const check = checkRecovery(firing({ resumes: 3 }), SAVED_AT + 7200, 500);
	expect(check.reasons).toEqual([
		"outage_too_long",
		"temperature_dropped",
		"repeated_resets",
	]);
	expect(check.offlineSeconds).toBe(7200);

	// without a checkpoint, nothing else can be judged
	const none = checkRecovery({ ...firing(), progress: null }, 0, Number.NaN);
	expect(none.reasons).toEqual(["checkpoint_damaged", "sensor_not_ready"]);
	expect(none.offlineSeconds).toBeNull();
});

test("a clock that syncs after boot makes a firing eligible", () => {
	expect(checkRecovery(firing(), 0, 1000).reasons).toEqual([
		"time_unavailable",
	]);
	expect(checkRecovery(firing(), SAVED_AT + 30, 1000).reasons).toEqual([]);
});

test("the limits are inclusive", () => {
	const tight: RecoveryLimits = {
		maxOutage: 600,
		maxTemperatureDrop: 50,
		maxTemperatureRise: 10,
		maxResumes: 2,
	};
	const once = firing({ resumes: 1 });
	expect(checkRecovery(once, SAVED_AT + 600, 950, tight).reasons).toEqual([]);
	expect(checkRecovery(once, SAVED_AT, 1010, tight).reasons).toEqual([]);
	expect(checkRecovery(once, SAVED_AT + 601, 949.5, tight).reasons).toEqual([
		"outage_too_long",
		"temperature_dropped",
	]);
	expect(checkRecovery(once, SAVED_AT, 1010.5, tight).reasons).toEqual([
		"temperature_rose",
	]);
	expect(
		checkRecovery(firing({ resumes: 2 }), SAVED_AT, 1000, tight).reasons
	).toEqual(["repeated_resets"]);
});

test("the resume count can't wrap", () => {
	expect(
		checkRecovery(firing({ resumes: 255 }), SAVED_AT, 1000, {
			...limits,
			maxResumes: 255,
		}).reasons
	).toEqual(["repeated_resets"]);
});

test("max_resumes 0 never allows a resume", () => {
	expect(
		checkRecovery(firing(), SAVED_AT, 1000, { ...limits, maxResumes: 0 })
			.reasons
	).toEqual(["repeated_resets"]);
});

test("reset reasons have names", () => {
	expect([...RESET_REASONS].sort()).toEqual(
		[
			"brownout",
			"external",
			"panic",
			"power_on",
			"software",
			"unknown",
			"watchdog",
		].sort()
	);
});
