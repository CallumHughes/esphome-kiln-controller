import type { ScheduleStep } from "@esphome-kiln-controller/contract";
import { stepsHash } from "@esphome-kiln-controller/contract/steps-hash";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	it as test,
	vi,
} from "vitest";
import recordedCooling from "../../../packages/contract/fixtures/firing/cooling.json";
import recorded from "../../../packages/contract/fixtures/firing/running.json";
import heating from "../../../packages/contract/fixtures/state/heating-ramp.json";
import lastReady from "../../../packages/contract/fixtures/state/last-ready.json";
import * as firingMarkers from "./lib/firing-markers";
import { MARKERS_KEY } from "./lib/marker-preference";
import * as measuredTrace from "./lib/measured-trace";
import { schedulePlot } from "./lib/schedule-plot";
import { MarkedScheduleProfile } from "./marked-schedule-profile";
import { fakeKiln, renderApp } from "./test-kiln";

vi.mock("@/lib/firing-markers", { spy: true });
vi.mock("@/lib/measured-trace", { spy: true });

const REACHED = /reached/iu;
// The hold can't be weighed against the cone shown.
const COMPARED = /than (?:the|this) cone|than cone/iu;

const glaze: ScheduleStep[] = [
	[100, 600, 0],
	[150, 1100, 0],
	[60, 1222, 15],
];

beforeEach(() => {
	localStorage.clear();
	// jsdom has no layout, and Recharts draws nothing in a box without a size.
	vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(640);
	vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(200);
});
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

const show = (steps: ScheduleStep[], start = 20) =>
	render(<MarkedScheduleProfile {...schedulePlot(steps, start)} />);

const toggle = () =>
	screen.getByLabelText("Show firing markers") as HTMLInputElement;
const details = () =>
	screen
		.getByText("About the firing markers")
		.closest("details") as HTMLDetailsElement;

/** The horizontal lines on the chart, not the selection's vertical one. */
function lines() {
	return [
		...screen
			.getByRole("slider")
			.querySelectorAll(".recharts-reference-line-line"),
	].filter((line) => line.getAttribute("y1") === line.getAttribute("y2"));
}

/** The markers' labels on the chart. The axes' own text has no °C. */
function labels() {
	return [...screen.getByRole("slider").querySelectorAll("text")]
		.map((text) => text.textContent)
		.filter((text) => text?.includes("°C"));
}

describe("the lines", () => {
	it("draws and labels the inversions and the nearest cone", () => {
		show(glaze);
		expect(labels()).toEqual([
			"Cristobalite ~220 °C",
			"Quartz 573 °C",
			"Cone 6 · 1222 °C",
		]);
		const dashes = lines().map((line) => line.getAttribute("stroke-dasharray"));
		expect(dashes).toHaveLength(3);
		expect(dashes[0]).toBe(dashes[1]);
		// Told apart by dashes, and from the selection line.
		expect(new Set([...dashes, "3 3"]).size).toBe(3);
	});

	it("draws none for a plan that crosses no marker", () => {
		show([[100, 200, 5]]);
		expect(lines()).toEqual([]);
		expect(labels()).toEqual([]);
		expect(details().textContent).toContain("crosses neither");
		expect(details().textContent).toContain("No cone line for this plan.");
	});

	it("keeps a cone above the plan's peak on the axis", () => {
		// Recharts would end this plan's axis at 1200.
		show([
			[150, 1100, 0],
			[150, 1200, 0],
		]);
		expect(labels()).toContain("Cone 5 · 1207 °C");
		// Recharts leaves out a line that is off the axis.
		expect(lines()).toHaveLength(3);
	});

	it("doesn't change the slider", () => {
		show(glaze);
		const slider = screen.getByRole("slider");
		const values = () => {
			fireEvent.keyDown(slider, { key: "End" });
			return ["aria-valuemax", "aria-valuenow", "aria-valuetext"].map((name) =>
				slider.getAttribute(name)
			);
		};
		const shown = values();
		expect(shown).toEqual(["4", "4", "Step 3 · Hold end · 11h 25m · 1222 °C"]);
		fireEvent.click(toggle());
		expect(slider.getAttribute("aria-valuenow")).toBe("4");
		expect(values()).toEqual(shown);
	});
});

describe("the toggle", () => {
	it("hides only the lines, and is remembered", () => {
		const first = show(glaze);
		expect(toggle().checked).toBe(true);
		fireEvent.click(toggle());
		expect(lines()).toEqual([]);
		expect(labels()).toEqual([]);
		expect(details().textContent).toContain("Cone 6 is nearest");
		first.unmount();

		show(glaze);
		expect(toggle().checked).toBe(false);
		expect(lines()).toEqual([]);
		fireEvent.click(toggle());
		expect(lines()).toHaveLength(3);
		expect(localStorage.getItem(MARKERS_KEY)).toBe("on");
	});

	it("is on when the stored value is junk", () => {
		localStorage.setItem(MARKERS_KEY, "{nonsense");
		show(glaze);
		expect(toggle().checked).toBe(true);
	});

	it("works for the session when storage throws", () => {
		const denied = () => {
			throw new DOMException("denied", "SecurityError");
		};
		vi.spyOn(Storage.prototype, "getItem").mockImplementation(denied);
		const write = vi
			.spyOn(Storage.prototype, "setItem")
			.mockImplementation(denied);
		const first = show(glaze);
		expect(toggle().checked).toBe(true);
		fireEvent.click(toggle());
		expect(lines()).toEqual([]);
		first.unmount();
		show(glaze);
		expect(toggle().checked).toBe(false);
		// Once it can be stored, storage decides again.
		write.mockRestore();
		fireEvent.click(toggle());
		expect(lines()).toHaveLength(3);
	});
});

describe("the details", () => {
	it("explains the cone, its column and the hold without claiming it was reached", () => {
		show(glaze);
		const text = details().textContent ?? "";
		expect(text).toContain("Cone 6 is nearest this plan's peak of 1222 °C.");
		expect(text).toContain("1222 °C in the 60 °C/h column");
		expect(text).toContain("This plan holds at its peak");
		expect(text).toContain("They never change the firing.");
		expect(text).not.toMatch(REACHED);
	});

	it("gives the plan's own final rate, not the column's", () => {
		show([[100, 1220, 0]]);
		const text = details().textContent ?? "";
		expect(text).toContain("60 °C/h column");
		expect(text).toContain("over its last 100 °C: 100 °C/h");
		expect(text).not.toContain("This plan holds at its peak");
	});

	it("doesn't say a short hold exceeds a cone well above the peak", () => {
		show([[15, 783, 1]]);
		const text = details().textContent ?? "";
		expect(text).toContain("Cone 013 is nearest this plan's peak of 783 °C.");
		expect(text).toContain("gives it as 807 °C in the 15 °C/h column");
		expect(text).toContain(
			"This plan holds at its peak. A hold adds heat work"
		);
		expect(text).toContain("compared with the same climb without one");
		expect(text).toContain("doesn't tell you whether a cone bent");
		expect(text).not.toMatch(COMPARED);
		expect(text).not.toMatch(REACHED);
	});

	it.each([
		["only cristobalite", 20, 400, "only the cristobalite inversion."],
		["only quartz", 300, 600, "only the quartz inversion."],
		["both", 20, 600, "both the cristobalite and quartz inversions."],
		[
			"neither",
			20,
			200,
			"neither the cristobalite nor the quartz inversion, so it has",
		],
	])("says when the plan crosses %s", (_, start, target, crossed) => {
		show([[100, target, 0]], start);
		expect(details().textContent).toContain(`This plan crosses ${crossed}`);
	});

	it("never gives a final rate of zero", () => {
		show([
			[1, 901, 43_200],
			[1, 901, 43_200],
			[1, 901, 43_200],
			[1, 1000, 0],
		]);
		expect(details().textContent).toContain(
			"over its last 100 °C: less than 0.1 °C/h, including any pauses."
		);
	});

	it("puts a missing cone down to the range for the plan's climb rate", () => {
		// 600 °C is in the chart, but not in the 15 °C/h column.
		show([[15, 600, 0]]);
		const text = details().textContent ?? "";
		expect(text).toContain("range of Orton's chart for this plan's climb rate");
		expect(text).toContain("Peaks up to 15 °C beyond that range");
	});

	it("has the whole cone table and every source", () => {
		show(glaze);
		const table = within(details()).getByRole("table", { hidden: true });
		const { caption, rows } = table as HTMLTableElement;
		expect(caption?.textContent).toContain("Cone temperatures in °C");
		expect(rows).toHaveLength(firingMarkers.CONES.length + 1);
		const scopes = [...table.querySelectorAll("th")].map(({ scope }) => scope);
		expect(scopes.filter((scope) => scope === "col")).toHaveLength(4);
		expect(scopes.filter((scope) => scope === "row")).toHaveLength(
			firingMarkers.CONES.length
		);
		const links = [...details().querySelectorAll("a")].map(({ href }) => href);
		expect(links).toEqual(
			expect.arrayContaining([
				...firingMarkers.INVERSIONS.map(({ source }) => source),
				firingMarkers.CONE_SOURCE.url,
				firingMarkers.CONE_GUIDANCE_URL,
			])
		);
	});
});

test("keeps the details open and the toggle off through edits in the preview", async () => {
	fakeKiln();
	renderApp("/new");
	const type = (label: string, value: string) =>
		fireEvent.change(screen.getByLabelText(label), { target: { value } });
	type("Step 1 Ramp (°C/h)", "100");
	type("Step 1 Target (°C)", "600");
	fireEvent.click(screen.getByText("About the firing markers"));
	// The browser reports the toggle in a later task.
	await waitFor(() => expect(details().open).toBe(true));
	await act(() => new Promise((resolve) => setTimeout(resolve)));
	fireEvent.click(toggle());
	fireEvent.click(toggle());
	type("Step 1 Target (°C)", "1220");
	expect(labels()).toContain("Cone 6 · 1222 °C");
	expect(details().open).toBe(true);
	fireEvent.click(toggle());
	// Clearing the only step takes the chart away until it's valid again.
	type("Step 1 Target (°C)", "");
	expect(screen.queryByRole("slider")).toBeNull();
	type("Step 1 Target (°C)", "1000");
	expect(details().open).toBe(true);
	expect(toggle().checked).toBe(false);
});

test("doesn't work out the markers or draw the record again on a Status poll", async () => {
	vi.useFakeTimers({ now: (heating.started_at + 310) * 1000 });
	let polls = 0;
	vi.stubGlobal("fetch", (url: string) => {
		if (url !== "/kiln/state") {
			return Promise.resolve(Response.json(recorded));
		}
		polls += 1;
		return Promise.resolve(
			Response.json({ ...heating, temperature: 312 + polls })
		);
	});
	renderApp("/status");
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(labels()).toContain("Quartz 573 °C");
	const drawn = lines();
	const { calls } = vi.mocked(firingMarkers.nearestCone).mock;
	const splits = vi.mocked(measuredTrace.splitCooling).mock.calls;
	const before = [calls.length, splits.length];
	const seen = polls;
	await act(() => vi.advanceTimersByTimeAsync(20_000));
	expect(polls).toBeGreaterThan(seen);
	expect(screen.getByText(`${312 + polls}.0`)).toBeDefined();
	expect([calls.length, splits.length]).toEqual(before);
	expect(lines()).toEqual(drawn);
	expect(details().open).toBe(false);
});

test("doesn't draw the last firing again on a poll once its record is final", async () => {
	const { started_at } = recordedCooling;
	vi.useFakeTimers({ now: (started_at + 5000) * 1000 });
	let polls = 0;
	vi.stubGlobal("fetch", (url: string) => {
		if (url !== "/kiln/state") {
			return Promise.resolve(
				Response.json({
					...recordedCooling,
					cooling: { ...recordedCooling.cooling, samples: [90, 70, 50] },
				})
			);
		}
		polls += 1;
		return Promise.resolve(
			Response.json({
				...lastReady,
				temperature: 40 - polls,
				last_firing: {
					...lastReady.last_firing,
					id: recordedCooling.id,
					schedule: {
						name: recordedCooling.schedule.name,
						steps_hash: stepsHash(
							recordedCooling.schedule.steps as ScheduleStep[]
						),
					},
					started_at,
				},
			})
		);
	});
	renderApp("/status");
	await act(() => vi.advanceTimersByTimeAsync(100));
	expect(screen.getByRole("slider")).toBeDefined();
	// Called on every render of the chart.
	const renders = vi.mocked(measuredTrace.isolatedSamples).mock.calls;
	const before = renders.length;
	const seen = polls;
	await act(() => vi.advanceTimersByTimeAsync(20_000));
	expect(polls).toBeGreaterThan(seen);
	expect(screen.getByText(`${40 - polls}.0`)).toBeDefined();
	expect(renders).toHaveLength(before);
});
