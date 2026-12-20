import type {
	Recovery,
	RecoveryReason,
	ResetReason,
} from "@esphome-kiln-controller/contract";
import { formatDuration } from "./schedule-plot";

// Plain words for an interrupted firing (#55). The keys are the contract's
// RESET_REASONS and RECOVERY_REASONS, typed so a new one fails type checks
// here. A value this UI doesn't know is still shown, as the kiln sent it.

const RESET_REASONS: Record<ResetReason, string> = {
	power_on: "The power was cut or switched off.",
	brownout: "The supply voltage dropped too low (a brownout).",
	panic: "The controller crashed (a software panic).",
	watchdog: "The controller stopped responding and its watchdog reset it.",
	software:
		"The controller restarted itself, for example after an update or a restart command.",
	external: "The reset button or an external reset signal restarted it.",
	unknown: "The controller couldn't tell why it restarted.",
};

const RECOVERY_REASONS: Record<RecoveryReason, string> = {
	checkpoint_damaged:
		"None of this firing's saved progress survived intact, so the kiln can't tell where it stopped.",
	sensor_not_ready: "The thermocouple has no reading yet.",
	time_unavailable:
		"The kiln's clock isn't synced, so it can't tell how long it was off. This may clear once the clock syncs.",
	outage_too_long: "The kiln was off for longer than its limit allows.",
	temperature_dropped:
		"The kiln has cooled further below the checkpoint than its limit allows.",
	temperature_rose:
		"The kiln got hotter than at the checkpoint, by more than its limit allows, while the heater was meant to be off. Check the heater relay.",
	repeated_resets:
		"This firing has already been resumed as many times as the kiln allows.",
};

function known<T extends string>(
	table: Record<T, string>,
	key: string
): key is T {
	return Object.hasOwn(table, key);
}

export function describeResetReason(reason: string) {
	return known(RESET_REASONS, reason)
		? RESET_REASONS[reason]
		: `The kiln reported the reset as “${reason}”.`;
}

export function describeRecoveryReason(reason: string) {
	return known(RECOVERY_REASONS, reason)
		? RECOVERY_REASONS[reason]
		: `The kiln gave another reason: “${reason}”.`;
}

/** Where the firing stopped, such as "Step 2 of 3, holding with 9m left". */
export function describeCheckpoint({ checkpoint, schedule }: Recovery) {
	if (!checkpoint) {
		return "Unknown";
	}
	const step = `Step ${checkpoint.step + 1} of ${schedule.steps.length}`;
	return checkpoint.phase === "hold"
		? `${step}, holding with ${formatDuration(checkpoint.hold_remaining)} left`
		: `${step}, ramping`;
}
