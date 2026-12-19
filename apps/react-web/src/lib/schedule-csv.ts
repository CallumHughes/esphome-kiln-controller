import { LIBRARY_LIMITS } from "./schedule-library";
import type { DraftStep } from "./step-draft";
import { blankStep, STEP_FIELDS } from "./step-draft";

const LINE_BREAK = /\r\n?|\n/u;

// One physical line per step. Quoted cells may contain commas and doubled quotes.
function cells(line: string, row: number) {
	const field =
		/(?:\s*"(?<quoted>(?:[^"]|"")*)"\s*|(?<plain>[^",]*))(?<comma>,|$)/uy;
	const values: string[] = [];
	while (true) {
		const match = field.exec(line)?.groups;
		if (!match) {
			throw new Error(`Row ${row} has invalid CSV quoting.`);
		}
		values.push(
			(match.quoted?.replaceAll('""', '"') ?? match.plain ?? "").trim()
		);
		if (!match.comma) {
			break;
		}
	}
	if (values.length !== STEP_FIELDS.length) {
		throw new Error(`Row ${row} needs three columns: ramp, target, hold.`);
	}
	return values;
}

export function parseScheduleCsv(text: string): DraftStep[] {
	const steps: DraftStep[] = [];
	let first = true;
	for (const [index, line] of text.split(LINE_BREAK).entries()) {
		if (!line.trim()) {
			continue;
		}
		const values = cells(line.trim(), index + 1);
		const header =
			first &&
			STEP_FIELDS.every((field, i) => values[i]?.toLowerCase() === field);
		first = false;
		if (header) {
			continue;
		}
		if (steps.length === LIBRARY_LIMITS.steps) {
			throw new Error(
				`A schedule can have up to ${LIBRARY_LIMITS.steps} steps.`
			);
		}
		const [ramp = "", target = "", hold = ""] = values;
		steps.push({ ...blankStep(ramp), target, hold });
	}
	if (!steps.length) {
		throw new Error("Include at least one step in the CSV file.");
	}
	return steps;
}
