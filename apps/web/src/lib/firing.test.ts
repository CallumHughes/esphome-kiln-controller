import { ERROR_REASONS } from "@esphome-kiln-controller/contract";
import { expect, test } from "vitest";
import { describeFiringError, FIRING_REASONS, FiringError } from "./firing";

const UNCONFIRMED_START = /Could not confirm whether the firing started/u;
const STILL_HEATING = /may still be heating/u;
const NOT_REPLACED = /Nothing was replaced/u;

test("copies the contract's firing reasons", () => {
	expect(FIRING_REASONS).toEqual({
		endFailed: ERROR_REASONS.endFailed,
		sensorNotReady: ERROR_REASONS.sensorNotReady,
		scheduleRunning: ERROR_REASONS.scheduleRunning,
		recoveryPending: ERROR_REASONS.recoveryPending,
		recoveryNone: ERROR_REASONS.recoveryNone,
		recoveryChanged: ERROR_REASONS.recoveryChanged,
		recoveryUnavailable: ERROR_REASONS.recoveryUnavailable,
	});
});

test("describes refused and unconfirmed requests", () => {
	expect(describeFiringError(new FiringError(0), "start")).toMatch(
		UNCONFIRMED_START
	);
	expect(describeFiringError(new TypeError("x"), "stop")).toMatch(
		STILL_HEATING
	);
	expect(
		describeFiringError(
			new FiringError(409, FIRING_REASONS.scheduleRunning),
			"start"
		)
	).toMatch(NOT_REPLACED);
	expect(
		describeFiringError(new FiringError(422, "ramp too low"), "start")
	).toBe("The kiln refused: ramp too low.");
	expect(describeFiringError(new FiringError(500), "stop")).toBe(
		"Kiln returned HTTP 500"
	);
});
