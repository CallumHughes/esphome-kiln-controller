import { KilnState } from "@esphome-kiln-controller/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";
import idle from "../../../../packages/contract/fixtures/state/idle.json";
import eligible from "../../../../packages/contract/fixtures/state/recovery-eligible-hold.json";
import { useResumeFiring } from "./firing";
import type { Reading } from "./kiln-state";
import {
	firingIdentity,
	kilnStateKey,
	LIVE_READING_LIMIT,
	POLL_INTERVAL,
	useKilnState,
} from "./kiln-state";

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

describe("an unbroken run of readings", () => {
	beforeEach(() => {
		vi.useFakeTimers({ now: 1_000_000 });
	});
	afterEach(() => {
		cleanup();
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

	/** Polls a kiln that fails while it's down. */
	async function poll() {
		const kiln = { down: false as boolean, clockJump: 0 };
		vi.stubGlobal("fetch", async (url: string) => {
			await new Promise((resolve) => setTimeout(resolve));
			if (url !== "/kiln/state") {
				return Response.json({ status: "ok" });
			}
			vi.setSystemTime(Date.now() + kiln.clockJump);
			return kiln.down ? Response.error() : Response.json(idle);
		});
		const client = new QueryClient();
		const wrapper = ({ children }: { children: ReactNode }) =>
			createElement(QueryClientProvider, { client }, children);
		const { result } = renderHook(
			() => ({ resume: useResumeFiring(), state: useKilnState() }),
			{ wrapper }
		);
		await pass(1);
		const reading = () => client.getQueryData(kilnStateKey) as Reading;
		return { client, kiln, reading, result };
	}

	it("lasts while the readings keep coming", async () => {
		const { reading } = await poll();
		const { readAt, unbrokenSince } = reading();
		expect(unbrokenSince).toBe(readAt);
		await pass(10 * POLL_INTERVAL);
		expect(reading().readAt).toBeGreaterThan(readAt + 2 * LIVE_READING_LIMIT);
		expect(reading().unbrokenSince).toBe(readAt);
	});

	it("starts again after a gap over the live limit", async () => {
		const { kiln, reading } = await poll();
		const { readAt } = reading();
		kiln.down = true;
		await pass(LIVE_READING_LIMIT);
		expect(reading().unbrokenSince).toBe(readAt);
		kiln.down = false;
		await pass(POLL_INTERVAL);
		expect(reading().readAt).toBeGreaterThan(readAt + LIVE_READING_LIMIT);
		expect(reading().unbrokenSince).toBe(reading().readAt);
	});

	it.each([
		["on", 60_000],
		["back", -60_000],
	])(
		"leaves out a reply if the clock moved %s while it was held",
		async (_, jump) => {
			const { kiln, reading } = await poll();
			const before = reading();
			// As when the browser is suspended: no timer runs, so it isn't aborted.
			kiln.clockJump = jump;
			await pass(POLL_INTERVAL);
			expect(reading()).toBe(before);
			kiln.clockJump = 0;
			await pass(POLL_INTERVAL + 10);
			expect(reading()).not.toBe(before);
			expect(reading().unbrokenSince).toBe(reading().readAt);
		}
	);

	it("starts again when the browser's clock is set back", async () => {
		const { reading } = await poll();
		vi.setSystemTime(500_000);
		await pass(POLL_INTERVAL);
		expect(reading().unbrokenSince).toBe(reading().readAt);
		expect(reading().readAt).toBeLessThan(1_000_000);
	});

	it("isn't stretched by a resume, which writes to the cache", async () => {
		const { client, kiln, reading, result } = await poll();
		const { readAt } = reading();
		kiln.down = true;
		await pass(LIVE_READING_LIMIT - 1000);
		act(() => result.current.resume.mutate(7));
		await pass(10);
		expect(reading()).toMatchObject({
			readAt,
			resumed: true,
			unbrokenSince: readAt,
		});
		expect(client.getQueryState(kilnStateKey)?.dataUpdatedAt).toBeGreaterThan(
			readAt
		);
		kiln.down = false;
		await pass(POLL_INTERVAL);
		expect(reading().resumed).toBeUndefined();
		expect(reading().readAt - readAt).toBeGreaterThan(LIVE_READING_LIMIT);
		expect(reading().unbrokenSince).toBe(reading().readAt);
	});
});
