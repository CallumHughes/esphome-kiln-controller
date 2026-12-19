import { describe, expect, it } from "vitest";
import { LIBRARY_LIMITS, stepError } from "./schedule-library";
import type { DraftStep } from "./step-draft";
import {
	addStep,
	blankStep,
	canAdd,
	canRemove,
	draftErrors,
	fromSchedule,
	isDirty,
	moveStep,
	removeStep,
	toSchedule,
	updateStep,
} from "./step-draft";

const three = () =>
	fromSchedule([
		[100, 600, 0],
		[150, 950, 15],
		[60, 1000, 10],
	]);
const targets = (draft: DraftStep[]) => draft.map((step) => step.target);

describe("editing steps", () => {
	it("round-trips a saved schedule", () => {
		expect(toSchedule(three())).toEqual([
			[100, 600, 0],
			[150, 950, 15],
			[60, 1000, 10],
		]);
	});

	it("gives every step its own key", () => {
		const keys = three().map((step) => step.key);
		expect(new Set(keys).size).toBe(3);
	});

	it("adds a step at the end that starts from the previous ramp", () => {
		const draft = addStep(three());
		expect(draft).toHaveLength(4);
		expect(draft[3]).toMatchObject({ ramp: "60", target: "", hold: "0" });
	});

	it("stops adding at the library's step limit", () => {
		let draft = [blankStep()];
		while (canAdd(draft)) {
			draft = addStep(draft);
		}
		expect(draft).toHaveLength(LIBRARY_LIMITS.steps);
		expect(addStep(draft)).toHaveLength(LIBRARY_LIMITS.steps);
	});

	it("removes the chosen step but never the last one", () => {
		const draft = three();
		expect(targets(removeStep(draft, 1))).toEqual(["600", "1000"]);
		const one = [blankStep()];
		expect(canRemove(one)).toBe(false);
		expect(removeStep(one, 0)).toHaveLength(1);
		expect(removeStep(draft, 7)).toHaveLength(3);
	});

	it("moves steps and keeps their keys", () => {
		const draft = three();
		const moved = moveStep(draft, 2, -1);
		expect(targets(moved)).toEqual(["600", "1000", "950"]);
		expect(moved[1]?.key).toBe(draft[2]?.key);
		expect(targets(moveStep(draft, 0, 1))).toEqual(["950", "600", "1000"]);
	});

	it("doesn't move past either end", () => {
		const draft = three();
		expect(targets(moveStep(draft, 0, -1))).toEqual(targets(draft));
		expect(targets(moveStep(draft, 2, 1))).toEqual(targets(draft));
	});

	it("changes one field of one step", () => {
		const draft = three();
		const key = draft[1]?.key ?? "";
		const changed = updateStep(draft, key, "hold", "30");
		expect(changed[1]?.hold).toBe("30");
		expect(changed[0]).toBe(draft[0]);
	});
});

describe("isDirty", () => {
	it("ignores keys and notices value, order and name changes", () => {
		const steps = three();
		const initial = { name: "Bisque", steps };
		expect(isDirty(initial, { name: "Bisque", steps: three() })).toBe(false);
		expect(isDirty(initial, { name: "Bisque 2", steps })).toBe(true);
		expect(
			isDirty(initial, { name: "Bisque", steps: moveStep(steps, 0, 1) })
		).toBe(true);
		const key = steps[0]?.key ?? "";
		expect(
			isDirty(initial, {
				name: "Bisque",
				steps: updateStep(steps, key, "ramp", "101"),
			})
		).toBe(true);
		expect(isDirty(initial, { name: "Bisque", steps: addStep(steps) })).toBe(
			true
		);
	});
});

describe("contract limits", () => {
	it.each([
		["ramp", "0", false],
		["ramp", "1", true],
		["ramp", "9999", true],
		["ramp", "10000", false],
		["target", "0", false],
		["target", "1", true],
		["target", "1400", true],
		["target", "1401", false],
		["hold", "-1", false],
		["hold", "0", true],
		["hold", "43200", true],
		["hold", "43201", false],
		["ramp", "12.5", false],
		["ramp", "12.0", false],
		["ramp", "", false],
		["ramp", "  ", false],
		["ramp", "1e3", false],
		["ramp", "0x10", false],
		["ramp", " 120 ", true],
	] as const)("%s %j valid: %s", (field, value, valid) => {
		expect(stepError(field, value) === undefined).toBe(valid);
	});

	it("names the range in the message", () => {
		expect(stepError("target", "2000")).toBe("Use 1 to 1400.");
	});

	it("counts every problem and keys step errors by step", () => {
		const draft = [blankStep(), ...three()];
		const errors = draftErrors("", draft, []);
		expect(errors.name).toBe("Enter a name.");
		// The blank step is missing its ramp and target.
		expect(errors.count).toBe(3);
		expect(Object.keys(errors.steps[draft[0]?.key ?? ""] ?? {})).toEqual([
			"ramp",
			"target",
		]);
		expect(errors.steps[draft[1]?.key ?? ""]).toEqual({});
	});

	it("allows a schedule to keep its own name", () => {
		const existing = [
			{ id: "1-1", revision: 1, name: "Bisque", step_count: 3 },
		];
		expect(draftErrors("Bisque", three(), existing, "1-1").count).toBe(0);
		expect(draftErrors("Bisque", three(), existing).name).toBe(
			"A schedule with this name already exists."
		);
	});
});
