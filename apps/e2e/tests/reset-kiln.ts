import {
	ERROR_REASONS,
	KilnState,
	LIBRARY_ERRORS,
} from "@esphome-kiln-controller/contract";
import type { APIRequestContext } from "@playwright/test";
import { SIMULATOR_URL } from "../servers";
import { expect } from "./fixtures";

// Cancel also discards an interrupted firing left by a power cut, which
// would otherwise refuse the next test's start.
export async function resetKiln({ request }: { request: APIRequestContext }) {
	const cancelled = await request.post(`${SIMULATOR_URL}/kiln/schedule/cancel`);
	expect(cancelled.ok()).toBe(true);
	const state = await request.get(`${SIMULATOR_URL}/kiln/state`);
	const { recovery, running } = KilnState.parse(await state.json());
	expect({ recovery, running }).toEqual({ recovery: null, running: false });

	// Cancel immediately reports idle, but OFF takes another tick. The
	// simulator checks busy before validating the body, so an empty POST
	// reaching validation proves writes are ready without storing anything.
	await expect
		.poll(async () => {
			const response = await request.post(`${SIMULATOR_URL}/kiln/schedules`);
			const { reason } = await response.json();
			if (response.status() === 409 && reason === LIBRARY_ERRORS.busy) {
				return false;
			}
			expect(response.status()).toBe(400);
			expect(reason).toBe(ERROR_REASONS.invalidBody);
			return true;
		})
		.toBe(true);
}
