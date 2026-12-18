import { readdirSync, readFileSync } from "node:fs";
import { Ajv } from "ajv";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { jsonSchemas } from "../scripts/json-schema.ts";
import {
	ERROR_REASONS,
	ErrorResponse,
	KilnState,
	OkResponse,
	ScheduleRequest,
	ScheduleResponse,
	scheduleRequestError,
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
// against what non-TS consumers (the firmware check, #4) will use.
const ajv = new Ajv({ allErrors: true });
const jsonSchema = Object.fromEntries(
	Object.entries(jsonSchemas()).map(([file, text]) => [
		file.replace(/\.json$/, ""),
		ajv.compile(JSON.parse(text)),
	]),
);

function expectValid(schema: z.ZodType, name: string, value: unknown) {
	expect(schema.safeParse(value).error?.issues).toBeUndefined();
	const validate = jsonSchema[name];
	expect(validate, `json-schema/${name}.json`).toBeDefined();
	validate?.(value);
	expect(validate?.errors ?? null).toBeNull();
}

describe("state fixtures", () => {
	const all = fixtures("state");
	it("covers idle, heating, holding and cooling", () => {
		const names = all.map(([f]) => f);
		for (const f of ["idle", "heating-ramp", "holding", "cooling"]) {
			expect(names).toContain(`${f}.json`);
		}
	});
	it.each(all)("%s is a KilnState", (_, value) => {
		expectValid(KilnState, "KilnState", value);
	});
});

describe("schedule request fixtures", () => {
	it.each(fixtures("schedule-request"))("%s is valid", (_, value) => {
		expectValid(ScheduleRequest, "ScheduleRequest", value);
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
			all.map(([, f]) => (f.response as { reason: string }).reason),
		);
		const { sensorNotReady, invalidBody, ...validation } = ERROR_REASONS;
		expect([...reasons].sort()).toEqual(Object.values(validation).sort());
	});

	it.each(all)("%s is rejected with the firmware's reason", (_, f) => {
		expectValid(ErrorResponse, "ErrorResponse", f.response);
		expect(ScheduleRequest.safeParse(f.request).success).toBe(false);
		expect(jsonSchema.ScheduleRequest?.(f.request)).toBe(false);
		expect(scheduleRequestError(f.request)).toBe(
			(f.response as { reason: string }).reason,
		);
	});
});

describe("response fixtures", () => {
	it.each(fixtures("response"))("%s is a schedule response", (_, value) => {
		expect(ScheduleResponse.safeParse(value).success).toBe(true);
		const ok = OkResponse.safeParse(value).success;
		expectValid(
			ok ? OkResponse : ErrorResponse,
			ok ? "OkResponse" : "ErrorResponse",
			value,
		);
	});
});

describe("KilnState", () => {
	const [[, idle]] = fixtures("state").filter(([f]) => f === "idle.json") as [
		[string, Record<string, unknown>],
	];

	it("rejects NaN temperature (JSON can only carry null)", () => {
		expect(
			KilnState.safeParse({ ...idle, temperature: Number.NaN }).success,
		).toBe(false);
	});
	it("rejects running with no steps", () => {
		expect(KilnState.safeParse({ ...idle, running: true }).success).toBe(false);
	});
	it("rejects unknown fields", () => {
		expect(KilnState.safeParse({ ...idle, extra: 1 }).success).toBe(false);
	});
	it("rejects a missing field", () => {
		const { temperature: _, ...rest } = idle;
		expect(KilnState.safeParse(rest).success).toBe(false);
	});
});

describe("json-schema/", () => {
	it.each(Object.entries(jsonSchemas()))("%s is up to date", (file, text) => {
		const committed = readFileSync(
			new URL(`json-schema/${file}`, root),
			"utf8",
		);
		expect(
			committed,
			"run `pnpm --filter @esphome-kiln-controller/contract generate`",
		).toBe(text);
	});
	it("has no stale files", () => {
		const generated = Object.keys(jsonSchemas()).sort();
		expect(readdirSync(new URL("json-schema/", root)).sort()).toEqual(
			generated,
		);
	});
});
