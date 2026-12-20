import type { ResetReason } from "@esphome-kiln-controller/contract";
import type { APIRequestContext } from "@playwright/test";
import { SIMULATOR_URL } from "../servers";
import { expect } from "./fixtures";

/**
 * Cuts the simulator's power for `outage_seconds` (default 60), then boots it
 * with `reset_reason` (default power_on). A running firing is kept for review
 * with the heater off. Simulator only: the device has no such endpoint.
 */
export async function powerCut(
	request: APIRequestContext,
	options: { outage_seconds?: number; reset_reason?: ResetReason } = {}
) {
	const response = await request.post(`${SIMULATOR_URL}/sim/power-cut`, {
		data: options,
	});
	expect(response.ok()).toBe(true);
}
