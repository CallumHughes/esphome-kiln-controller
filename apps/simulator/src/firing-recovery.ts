// check_recovery() in firmware/components/kiln_api/firing_recovery.cpp: when an
// interrupted firing may be resumed. Keep it in step with the C++;
// test/firing-recovery.test.ts ports its tests case for case.
import type { RecoveryReason } from "@esphome-kiln-controller/contract";
import type { InterruptedFiring } from "./firing-store";

// The kiln_api YAML's `recovery:` defaults (__init__.py).
export interface RecoveryLimits {
	// most seconds between the last checkpoint and now
	maxOutage: number;
	maxResumes: number;
	// °C
	maxTemperatureDrop: number;
	maxTemperatureRise: number;
}

export const DEFAULT_RECOVERY_LIMITS: RecoveryLimits = {
	maxOutage: 3600,
	maxTemperatureDrop: 150,
	maxTemperatureRise: 25,
	maxResumes: 1,
};

export interface RecoveryCheck {
	// seconds since the last checkpoint, null without a synced clock
	offlineSeconds: number | null;
	// every reason recovery is refused, in the firmware's order
	reasons: RecoveryReason[];
}

const f32 = Math.fround;

// `now` is unix seconds, 0 while the clock isn't synced. `temperature` is NaN
// without a reading.
export function checkRecovery(
	firing: InterruptedFiring,
	now: number,
	temperature: number,
	limits: RecoveryLimits = DEFAULT_RECOVERY_LIMITS
): RecoveryCheck {
	const check: RecoveryCheck = { offlineSeconds: null, reasons: [] };
	const { progress } = firing;
	if (!progress) {
		check.reasons.push("checkpoint_damaged");
	}
	if (Number.isNaN(temperature)) {
		check.reasons.push("sensor_not_ready");
	}
	if (!progress) {
		return check;
	}
	// a clock behind the checkpoint is as unknown as no clock at all
	if (now && progress.savedAt && now >= progress.savedAt) {
		check.offlineSeconds = now - progress.savedAt;
	}
	if (check.offlineSeconds === null) {
		check.reasons.push("time_unavailable");
	} else if (check.offlineSeconds > limits.maxOutage) {
		check.reasons.push("outage_too_long");
	}
	if (!Number.isNaN(temperature)) {
		if (
			f32(progress.temperature - temperature) > f32(limits.maxTemperatureDrop)
		) {
			check.reasons.push("temperature_dropped");
		}
		if (
			f32(temperature - progress.temperature) > f32(limits.maxTemperatureRise)
		) {
			check.reasons.push("temperature_rose");
		}
	}
	if (progress.resumes >= limits.maxResumes) {
		check.reasons.push("repeated_resets");
	}
	return check;
}
