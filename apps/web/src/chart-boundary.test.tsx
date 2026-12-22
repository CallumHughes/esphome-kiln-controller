import {
	act,
	cleanup,
	fireEvent,
	screen,
	within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import recorded from "../../../packages/contract/fixtures/firing/running.json";
import firingNone from "../../../packages/contract/fixtures/response/firing-none.json";
import heating from "../../../packages/contract/fixtures/state/heating-ramp.json";
import lastCooling from "../../../packages/contract/fixtures/state/last-cooling.json";
import { renderApp } from "./test-kiln";

// Whole routes: without the boundary, the router's error page would replace
// Status and take Stop with it.

const chart = vi.hoisted(() => ({ broken: false }));

vi.mock("@/lib/local-time", async (load) => {
	const actual = await load<typeof import("./lib/local-time")>();
	return {
		...actual,
		localTimeFormatter: (startedAt: number, duration: number) => {
			if (chart.broken) {
				throw new RangeError("Invalid time value");
			}
			return actual.localTimeFormatter(startedAt, duration);
		},
	};
});

const FAILED = "This UI couldn't draw the chart for this firing.";

beforeEach(() => {
	vi.useFakeTimers({ now: (heating.started_at + 310) * 1000 });
	// React reports the errors a boundary catches.
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
	cleanup();
	chart.broken = false;
	vi.restoreAllMocks();
	vi.useRealTimers();
});

const wait = (ms = 100) => act(() => vi.advanceTimersByTimeAsync(ms));

/** Opens Status on a kiln with this state and record. */
async function openStatus(state: object, record?: object) {
	const kiln = { requests: [] as string[], state, record };
	vi.stubGlobal("fetch", (url: string) => {
		kiln.requests.push(url);
		if (url === "/kiln/state") {
			return Promise.resolve(Response.json(kiln.state));
		}
		if (url === "/kiln/schedule/cancel") {
			return Promise.resolve(Response.json({ status: "ok" }));
		}
		return Promise.resolve(
			kiln.record
				? Response.json(kiln.record)
				: Response.json(firingNone, { status: 404 })
		);
	});
	renderApp("/status");
	await wait();
	return kiln;
}

test("a record with an impossible interval leaves the readings and Stop", async () => {
	await openStatus(heating, {
		...recorded,
		interval_s: 60 * 2 ** 38,
		samples: [1, 2],
	});
	expect(screen.getByText("312.5")).toBeDefined();
	expect(screen.getByRole("button", { name: "Stop firing" })).toBeDefined();
	expect(screen.queryByRole("slider")).toBeNull();
	expect(screen.queryByText(FAILED)).toBeNull();
});

test.each([
	["the recorded line", recorded],
	["only the live line", { ...recorded, samples: [] }],
])(
	"a chart of %s that can't be drawn leaves Stop working",
	async (_, record) => {
		chart.broken = true;
		const kiln = await openStatus(heating, record);
		expect(screen.getByText(FAILED)).toBeDefined();
		expect(screen.queryByRole("slider")).toBeNull();
		expect(screen.getByText("Connected")).toBeDefined();
		expect(screen.getByText("312.5")).toBeDefined();
		expect(screen.getByRole("list", { name: "Schedule steps" })).toBeDefined();
		fireEvent.click(screen.getByRole("button", { name: "Stop firing" }));
		fireEvent.click(
			within(screen.getByRole("alertdialog")).getByRole("button", {
				name: "Stop firing",
			})
		);
		await wait();
		expect(kiln.requests).toContain("/kiln/schedule/cancel");
	}
);

test("the next firing's chart is drawn again", async () => {
	chart.broken = true;
	const kiln = await openStatus(heating, recorded);
	chart.broken = false;
	await wait(5000);
	expect(screen.getByText(FAILED)).toBeDefined();
	kiln.record = { ...recorded, id: heating.id + 1 };
	kiln.state = { ...heating, id: heating.id + 1 };
	await wait(5000);
	expect(screen.queryByText(FAILED)).toBeNull();
	expect(screen.getByRole("slider")).toBeDefined();
});

test("a last firing's chart that can't be drawn leaves its card", async () => {
	chart.broken = true;
	const { last_firing } = lastCooling;
	await openStatus(lastCooling, {
		...recorded,
		id: last_firing.id,
		schedule: { name: last_firing.schedule.name, steps: [[200, 600, 5]] },
		started_at: last_firing.started_at,
		start_temperature: last_firing.start_temperature,
	});
	expect(screen.getByText(FAILED)).toBeDefined();
	expect(screen.getByText("601.5 °C")).toBeDefined();
	expect(screen.getByText("Cooling")).toBeDefined();
});
