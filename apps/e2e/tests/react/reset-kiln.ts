import {
	ERROR_REASONS,
	LIBRARY_ERRORS,
} from "@esphome-kiln-controller/contract";
import type { APIRequestContext } from "@playwright/test";
import { SIMULATOR_URL } from "../../servers";
import { expect } from "../fixtures";

export async function resetKiln({ request }: { request: APIRequestContext }) {
	const cancelled = await request.post(`${SIMULATOR_URL}/kiln/schedule/cancel`);
	expect(cancelled.ok()).toBe(true);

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
