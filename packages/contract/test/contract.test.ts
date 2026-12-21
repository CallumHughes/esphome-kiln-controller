import { readdirSync, readFileSync } from "node:fs";
import { Ajv } from "ajv";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import operations from "../fixtures/library/operations.json" with {
	type: "json",
};
import { jsonSchemas } from "../scripts/json-schema.ts";
import type { RECOVERY_REASONS } from "../src/index.ts";
import {
	ERROR_REASONS,
	ErrorResponse,
	FIRING_RECORD_LIMITS,
	FiringRecord,
	KilnState,
	OkResponse,
	ResumeRequest,
	ScheduleRequest,
	ScheduleResponse,
	scheduleRequestError,
	schemas,
} from "../src/index.ts";

const root = new URL("../", import.meta.url);

function fixtures(dir: string): [string, unknown][] {
	const url = new URL(`fixtures/${dir}/`, root);
	return readdirSync(url)
		.filter((f) => f.endsWith(".json"))
		.sort()
		.map((f) => [f, JSON.parse(readFileSync(new URL(f, url), "utf8"))]);
}

// Each generated JSON Schema, compiled, so every fixture is also checked
// against what non-TS consumers (firmware/test/contract) use.
const ajv = new Ajv({ allErrors: true });
const jsonSchema = Object.fromEntries(
	Object.entries(jsonSchemas()).map(([file, text]) => [
		file.slice(0, -".json".length),
		ajv.compile(JSON.parse(text)),
	])
);

function validateFixture(schema: z.ZodType, name: string, value: unknown) {
	schema.parse(value);
	const validate = jsonSchema[name];
	if (!validate) {
		throw new Error(`Missing json-schema/${name}.json`);
	}
	if (!validate(value)) {
		throw new Error(ajv.errorsText(validate.errors));
	}
}

describe("state fixtures", () => {
	const all = fixtures("state");
	it("covers idle, heating, holding, cooling and recovery", () => {
		const names = all.map(([f]) => f);
		for (const f of [
			"idle",
			"heating-ramp",
			"holding",
			"cooling",
			"last-cooling",
			"last-ready",
			"last-unknown",
			"recovery-eligible-hold",
			"recovery-ineligible",
			"recovery-checkpoint-damaged",
		]) {
			expect(names).toContain(`${f}.json`);
		}
	});
	it.each(all)("%s is a KilnState", (_, value) => {
		validateFixture(KilnState, "KilnState", value);
	});
});

describe("schedule request fixtures", () => {
	it.each(fixtures("schedule-request"))("%s is valid", (_, value) => {
		validateFixture(ScheduleRequest, "ScheduleRequest", value);
		expect(scheduleRequestError(value)).toBeUndefined();
	});
});

describe("schedule error fixtures", () => {
	const all = fixtures("schedule-error") as [
		string,
		{ request: unknown; response: unknown },
	][];

	it("cover every validation reason", () => {
		const reasons = new Set(
			all.map(([, f]) => (f.response as { reason: string }).reason)
		);
		const {
			sensorNotReady,
			scheduleRunning,
			invalidBody,
			recoveryPending,
			recoveryId,
			recoveryNone,
			recoveryChanged,
			recoveryUnavailable,
			endFailed,
			firingNone,
			firingSince,
			...validation
		} = ERROR_REASONS;
		expect([...reasons].sort()).toEqual(Object.values(validation).sort());
	});

	it.each(all)("%s is rejected with the firmware's reason", (_, f) => {
		validateFixture(ErrorResponse, "ErrorResponse", f.response);
		expect(ScheduleRequest.safeParse(f.request).success).toBe(false);
		expect(jsonSchema.ScheduleRequest?.(f.request)).toBe(false);
		expect(scheduleRequestError(f.request)).toBe(
			(f.response as { reason: string }).reason
		);
	});
});

describe("response fixtures", () => {
	it.each(fixtures("response"))("%s is a schedule response", (_, value) => {
		expect(ScheduleResponse.safeParse(value).success).toBe(true);
		const ok = OkResponse.safeParse(value).success;
		validateFixture(
			ok ? OkResponse : ErrorResponse,
			ok ? "OkResponse" : "ErrorResponse",
			value
		);
	});
});

describe("KilnState", () => {
	const [[, idle]] = fixtures("state").filter(([f]) => f === "idle.json") as [
		[string, Record<string, unknown>],
	];

	it("requires a recent firing and a valid reading at or below the threshold for ready", () => {
		const ready = KilnState.parse(
			fixtures("state").find(([name]) => name === "last-ready.json")?.[1]
		);
		for (const change of [
			{ temperature: null },
			{ temperature: 51 },
			{ last_firing: null },
			{ opening: null },
			{ opening: { ...ready.opening, valid_for_ms: 0 } },
			{ opening: { ...ready.opening, valid_for_ms: 30_001 } },
		]) {
			expect(KilnState.safeParse({ ...ready, ...change }).success).toBe(false);
		}
	});
	it("rejects NaN temperature (JSON can only carry null)", () => {
		expect(
			KilnState.safeParse({ ...idle, temperature: Number.NaN }).success
		).toBe(false);
	});
	it("rejects running with no steps", () => {
		expect(KilnState.safeParse({ ...idle, running: true }).success).toBe(false);
	});
	it("rejects unknown fields", () => {
		expect(KilnState.safeParse({ ...idle, extra: 1 }).success).toBe(false);
	});
	it("has id 0 exactly when idle", () => {
		const [[, holding]] = fixtures("state").filter(
			([f]) => f === "holding.json"
		) as [[string, KilnState]];
		expect(KilnState.safeParse({ ...idle, id: 1 }).success).toBe(false);
		expect(KilnState.safeParse({ ...holding, id: 0 }).success).toBe(false);
		expect(KilnState.safeParse({ ...holding, id: 1.5 }).success).toBe(false);
	});
	it("rejects a missing field", () => {
		const { temperature: _, ...rest } = idle;
		expect(KilnState.safeParse(rest).success).toBe(false);
	});
});

describe("Recovery", () => {
	const [[, eligible]] = fixtures("state").filter(
		([f]) => f === "recovery-eligible-hold.json"
	) as [[string, KilnState]];
	const recovery = eligible.recovery as NonNullable<KilnState["recovery"]>;
	const withRecovery = (change: Partial<typeof recovery>) => ({
		...eligible,
		recovery: { ...recovery, ...change },
	});

	it("keeps its id once resumed", () => {
		const [[, resumed]] = fixtures("state").filter(
			([f]) => f === "resumed-hold.json"
		) as [[string, KilnState]];
		expect(resumed.id).toBe(recovery.id);
		expect(resumed.schedule).toEqual(recovery.schedule);
		expect(resumed.started_at).toBe(recovery.started_at);
	});
	it("is only reported while no schedule runs", () => {
		const [[, holding]] = fixtures("state").filter(
			([f]) => f === "holding.json"
		) as [[string, KilnState]];
		expect(KilnState.safeParse({ ...holding, recovery }).success).toBe(false);
	});
	it("is eligible exactly when there are no reasons", () => {
		expect(KilnState.safeParse(withRecovery({ eligible: false })).success).toBe(
			false
		);
		expect(
			KilnState.safeParse(withRecovery({ reasons: ["repeated_resets"] }))
				.success
		).toBe(false);
	});
	it("has no checkpoint exactly when it reports checkpoint_damaged", () => {
		expect(
			KilnState.safeParse(withRecovery({ checkpoint: null })).success
		).toBe(false);
		expect(
			KilnState.safeParse(
				withRecovery({ eligible: false, reasons: ["checkpoint_damaged"] })
			).success
		).toBe(false);
	});
	it("rejects a checkpoint past the end of its schedule", () => {
		const checkpoint = recovery.checkpoint as NonNullable<
			typeof recovery.checkpoint
		>;
		expect(
			KilnState.safeParse(
				withRecovery({ checkpoint: { ...checkpoint, step: 3 } })
			).success
		).toBe(false);
	});
	it("rejects unknown reasons", () => {
		expect(
			KilnState.safeParse(
				withRecovery({
					eligible: false,
					reasons: ["unknown" as (typeof RECOVERY_REASONS)[number]],
				})
			).success
		).toBe(false);
	});
});

describe("FiringRecord", () => {
	const all = fixtures("firing") as [string, FiringRecord][];
	const named = (name: string) => {
		const found = all.find(([f]) => f === `${name}.json`);
		if (!found) {
			throw new Error(`Missing fixtures/firing/${name}.json`);
		}
		return found[1];
	};
	const running = named("running");
	const cooling = named("cooling");
	const accepts = (change: object) =>
		FiringRecord.safeParse({ ...running, ...change }).success;

	it.each(all)("%s is a FiringRecord", (_, value) => {
		validateFixture(FiringRecord, "FiringRecord", value);
	});
	it("fixtures cover a gap while running", () => {
		expect(named("running-gap").samples).toContain(null);
		expect(named("running-gap").cooling).toBeNull();
	});
	it.each([8, 12])("cooling-since-%i leaves out that many samples", (since) => {
		const { samples } = cooling;
		expect(named(`cooling-since-${since}`)).toEqual({
			...cooling,
			samples: samples.slice(since),
			cooling: cooling.cooling && {
				...cooling.cooling,
				samples: cooling.cooling.samples.slice(
					Math.max(0, since - samples.length)
				),
			},
		});
	});
	it("only takes 60 s doubled as the firing's interval", () => {
		for (const interval_s of [60, 120, 1920]) {
			expect(accepts({ interval_s })).toBe(true);
		}
		for (const interval_s of [0, 30, 90, 180]) {
			expect(accepts({ interval_s })).toBe(false);
		}
	});
	it("only takes 120 s as the cooling's interval", () => {
		expect(accepts({ cooling: { ...cooling.cooling, interval_s: 240 } })).toBe(
			false
		);
	});
	it("caps a page's samples, firing and cooling together", () => {
		const { samples: max } = FIRING_RECORD_LIMITS.page;
		const page = (firing: number, cool: number) =>
			accepts({
				samples: Array.from({ length: firing }, () => 20),
				cooling: {
					...cooling.cooling,
					samples: Array.from({ length: cool }, () => 20),
				},
			});
		expect(page(max, 0)).toBe(true);
		expect(page(0, max)).toBe(true);
		expect(page(max - 10, 10)).toBe(true);
		expect(page(max + 1, 0)).toBe(false);
		expect(page(0, max + 1)).toBe(false);
		expect(page(max, 1)).toBe(false);
	});
	it("fixtures cover a full page before the cooling's turn", () => {
		const more = named("more");
		expect(more.more).toBe(true);
		expect(more.samples).toHaveLength(FIRING_RECORD_LIMITS.page.samples);
		expect(more.cooling?.samples).toEqual([]);
	});
	it("rejects unknown and missing fields", () => {
		expect(accepts({ extra: 1 })).toBe(false);
		expect(accepts({ cooling: undefined })).toBe(false);
		expect(accepts({ more: undefined })).toBe(false);
	});
});

describe("resume requests", () => {
	const cases = JSON.parse(
		readFileSync(new URL("fixtures/resume/requests.json", root), "utf8")
	) as { request: unknown; id?: number; reason?: string }[];
	const valid = cases.filter((c) => c.reason === undefined);
	const invalid = cases.filter((c) => c.reason !== undefined);

	it.each(valid)("accepts $request", ({ request, id }) => {
		validateFixture(ResumeRequest, "ResumeRequest", request);
		expect(ResumeRequest.parse(request).id).toBe(id);
	});
	it.each(invalid)("rejects $request", ({ request, reason }) => {
		expect(reason).toBe(ERROR_REASONS.recoveryId);
		expect(ResumeRequest.safeParse(request).error?.issues[0]?.message).toBe(
			reason
		);
		expect(jsonSchema.ResumeRequest?.(request)).toBe(false);
	});
});

describe("json-schema/", () => {
	it.each(Object.entries(jsonSchemas()))("%s is up to date", (file, text) => {
		const committed = readFileSync(
			new URL(`json-schema/${file}`, root),
			"utf8"
		);
		expect(
			committed,
			"run `pnpm --filter @esphome-kiln-controller/contract generate`"
		).toBe(text);
	});
	it("has no stale files", () => {
		const generated = Object.keys(jsonSchemas()).sort();
		expect(readdirSync(new URL("json-schema/", root)).sort()).toEqual(
			generated
		);
	});
});

describe("library operations", () => {
	it.each(operations)(
		"validates $path ($status)",
		({ path, request, status, response }) => {
			const remove = path.endsWith("/delete");
			const save = path ? "LibraryUpdateRequest" : "LibraryCreateRequest";
			const input = remove ? "LibraryDeleteRequest" : save;
			if (request && status !== 422) {
				validateFixture(schemas[input], input, request);
			}
			const issue = request
				? schemas[input].safeParse(request).error?.issues[0]?.message
				: undefined;
			expect(issue).toBe(status === 422 ? response.reason : undefined);
			const read = request || path ? "SavedSchedule" : "ScheduleLibrary";
			const success = remove ? "OkResponse" : read;
			const output = status === 200 ? success : "ErrorResponse";
			validateFixture(schemas[output], output, response);
		}
	);
});
