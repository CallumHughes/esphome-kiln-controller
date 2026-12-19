import type { ScheduleStep } from "@esphome-kiln-controller/contract";
import type { ScheduleSummary, StepField } from "./schedule-library";
import { LIBRARY_LIMITS, nameError, stepError } from "./schedule-library";

/** A step as typed. `key` stays with the step when steps are reordered. */
export interface DraftStep {
	hold: string;
	key: string;
	ramp: string;
	target: string;
}

export const STEP_FIELDS: readonly StepField[] = ["ramp", "target", "hold"];

let nextKey = 0;
function newKey() {
	nextKey += 1;
	return `step-${nextKey}`;
}

export function blankStep(ramp = ""): DraftStep {
	return { key: newKey(), ramp, target: "", hold: "0" };
}

export function fromSchedule(steps: readonly ScheduleStep[]): DraftStep[] {
	return steps.map(([ramp, target, hold]) => ({
		key: newKey(),
		ramp: String(ramp),
		target: String(target),
		hold: String(hold),
	}));
}

/** Only call once `draftErrors` reports no step errors. */
export function toSchedule(draft: readonly DraftStep[]): ScheduleStep[] {
	return draft.map((step) => [
		Number(step.ramp.trim()),
		Number(step.target.trim()),
		Number(step.hold.trim()),
	]);
}

export const canAdd = (draft: readonly DraftStep[]) =>
	draft.length < LIBRARY_LIMITS.steps;
export const canRemove = (draft: readonly DraftStep[]) => draft.length > 1;

/** Adds a step at the end, starting from the previous step's ramp. */
export function addStep(draft: readonly DraftStep[]): DraftStep[] {
	if (!canAdd(draft)) {
		return [...draft];
	}
	return [...draft, blankStep(draft.at(-1)?.ramp ?? "")];
}

export function removeStep(
	draft: readonly DraftStep[],
	index: number
): DraftStep[] {
	if (!canRemove(draft) || index < 0 || index >= draft.length) {
		return [...draft];
	}
	return draft.toSpliced(index, 1);
}

export function moveStep(
	draft: readonly DraftStep[],
	index: number,
	delta: number
): DraftStep[] {
	const to = index + delta;
	const step = draft[index];
	if (!step || to < 0 || to >= draft.length) {
		return [...draft];
	}
	return draft.toSpliced(index, 1).toSpliced(to, 0, step);
}

export function updateStep(
	draft: readonly DraftStep[],
	key: string,
	field: StepField,
	value: string
): DraftStep[] {
	return draft.map((step) =>
		step.key === key ? { ...step, [field]: value } : step
	);
}

export type StepErrors = Partial<Record<StepField, string>>;

export interface DraftErrors {
	count: number;
	name?: string;
	/** Keyed by `DraftStep.key`. */
	steps: Record<string, StepErrors>;
}

export function draftErrors(
	name: string,
	draft: readonly DraftStep[],
	existing: readonly ScheduleSummary[],
	ownId?: string
): DraftErrors {
	const result: DraftErrors = {
		count: 0,
		name: nameError(name, existing, ownId),
		steps: {},
	};
	if (result.name) {
		result.count += 1;
	}
	for (const step of draft) {
		const errors: StepErrors = {};
		for (const field of STEP_FIELDS) {
			const message = stepError(field, step[field].trim());
			if (message) {
				errors[field] = message;
				result.count += 1;
			}
		}
		result.steps[step.key] = errors;
	}
	return result;
}

/** Whether the name or steps differ from what was loaded. Ignores keys. */
export function isDirty(
	initial: { name: string; steps: readonly DraftStep[] },
	current: { name: string; steps: readonly DraftStep[] }
) {
	if (initial.name !== current.name) {
		return true;
	}
	if (initial.steps.length !== current.steps.length) {
		return true;
	}
	return initial.steps.some((step, index) => {
		const other = current.steps[index];
		return STEP_FIELDS.some((field) => step[field] !== other?.[field]);
	});
}
