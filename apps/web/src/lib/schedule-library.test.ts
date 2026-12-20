import {
	LIBRARY_LIMITS as CONTRACT_LIBRARY_LIMITS,
	LIBRARY_ERRORS,
	LIMITS,
} from "@esphome-kiln-controller/contract";
import { afterEach, describe, expect, it, test, vi } from "vitest";
import operations from "../../../../packages/contract/fixtures/library/operations.json";
import {
	copyName,
	describeError,
	LIBRARY_LIMITS,
	LIBRARY_REASONS,
	LibraryError,
	nameBytes,
	nameError,
	readLibrary,
	readSchedule,
	STEP_LIMITS,
	stepError,
} from "./schedule-library";

const SHORTEN = /Shorten the name/u;
const UNSUPPORTED = /unsupported/u;
const STEP_RANGE = /^Use \d+ to \d+\.$/u;
const UNREACHABLE = /Could not reach the kiln/u;

afterEach(() => {
	vi.unstubAllGlobals();
});

const entry = (id: string, name: string) => ({
	id,
	revision: 1,
	name,
	step_count: 1,
});

test("copies the contract's limits and reasons", () => {
	expect(LIBRARY_LIMITS).toEqual(CONTRACT_LIBRARY_LIMITS);
	expect(STEP_LIMITS).toEqual(LIMITS);
	for (const [key, reason] of Object.entries(LIBRARY_REASONS)) {
		expect(LIBRARY_ERRORS[key as keyof typeof LIBRARY_ERRORS]).toBe(reason);
	}
});

describe("nameError", () => {
	const existing = [entry("0-1", "Bisque"), entry("1-1", "Glaze")];

	it("accepts a new name after trimming", () => {
		expect(nameError("  Slow bisque ", existing)).toBeUndefined();
	});

	it.each([
		["", "Enter a name."],
		["   ", "Enter a name."],
		["Glaze", "A schedule with this name already exists."],
	])("rejects %j", (name, message) => {
		expect(nameError(name, existing)).toBe(message);
	});

	it("matches names case-sensitively, as the kiln does", () => {
		expect(nameError("glaze", existing)).toBeUndefined();
	});

	it("lets a schedule keep its own name", () => {
		expect(nameError("Glaze", existing, "1-1")).toBeUndefined();
	});

	it("limits UTF-8 bytes rather than characters", () => {
		expect(nameError("🔥".repeat(16), [])).toBeUndefined();
		expect(nameError("🔥".repeat(17), [])).toMatch(SHORTEN);
	});

	it("rejects characters the kiln can't store", () => {
		expect(nameError("a\0b", [])).toMatch(UNSUPPORTED);
		expect(nameError("a\uD800", [])).toMatch(UNSUPPORTED);
	});
});

describe("copyName", () => {
	it("numbers copies that would clash", () => {
		expect(copyName("Bisque", [])).toBe("Bisque copy");
		expect(
			copyName("Bisque", [
				entry("a", "Bisque copy"),
				entry("b", "Bisque copy 2"),
			])
		).toBe("Bisque copy 3");
	});

	it("shortens long names to fit the limit without splitting characters", () => {
		const name = copyName("🔥".repeat(16), []);
		expect(name.endsWith(" copy")).toBe(true);
		expect(nameBytes(name)).toBeLessThanOrEqual(LIBRARY_LIMITS.nameBytes);
		expect(nameError(name, [])).toBeUndefined();
	});

	it("numbers a copy of a copy instead of adding another suffix", () => {
		const bisque = entry("a", "Bisque");
		const copy = entry("b", "Bisque copy");
		const copy2 = entry("c", "Bisque copy 2");
		const copy3 = entry("d", "Bisque copy 3");
		expect(copyName("Bisque copy", [bisque, copy])).toBe("Bisque copy 2");
		expect(copyName("Bisque copy 2", [bisque, copy, copy2])).toBe(
			"Bisque copy 3"
		);
		expect(copyName("Bisque copy 2", [copy, copy2, copy3])).toBe(
			"Bisque copy 4"
		);
	});

	it("never suggests the source name, even before the library loads", () => {
		expect(copyName("Bisque copy", [])).toBe("Bisque copy 2");
		expect(copyName("Bisque copy 2", [])).toBe("Bisque copy");
	});

	it("keeps names that only look like copies", () => {
		expect(copyName("copy", [])).toBe("copy copy");
		expect(copyName("Bisque copycat", [])).toBe("Bisque copycat copy");
		expect(copyName("Bisque copy 0", [])).toBe("Bisque copy 0 copy");
	});

	it("numbers copies of long multi-byte copies within the limit", () => {
		const first = copyName("🔥".repeat(16), []);
		const second = copyName(first, [entry("a", first)]);
		expect(second.endsWith(" copy 2")).toBe(true);
		expect(second).not.toContain("copy copy");
		expect(nameBytes(second)).toBeLessThanOrEqual(LIBRARY_LIMITS.nameBytes);
		expect(nameError(second, [entry("a", first)])).toBeUndefined();
	});
});

test("stepError applies the firing limits to whole numbers", () => {
	expect(stepError("ramp", "100")).toBeUndefined();
	expect(stepError("hold", "0")).toBeUndefined();
	expect(stepError("target", "1400")).toBeUndefined();
	for (const [field, value] of [
		["ramp", "0"],
		["ramp", ""],
		["target", "1401"],
		["hold", "1.5"],
		["hold", "-1"],
	] as const) {
		expect(stepError(field, value)).toMatch(STEP_RANGE);
	}
});

describe("requests", () => {
	it("reads the list and a schedule from the contract fixtures", async () => {
		const [list, , listed, single] = operations;
		const fetchMock = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(Response.json(listed?.response))
			.mockResolvedValueOnce(Response.json(single?.response));
		vi.stubGlobal("fetch", fetchMock);
		expect(list?.response).toEqual({ schedules: [] });
		expect(await readLibrary()).toEqual(listed?.response.schedules);
		expect(await readSchedule("0-1")).toEqual(single?.response);
		expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
			"/kiln/schedules",
			"/kiln/schedules/0-1",
		]);
	});

	it("reports the kiln's reason", async () => {
		vi.stubGlobal("fetch", async () =>
			Response.json(
				{ status: "error", reason: LIBRARY_ERRORS.missing },
				{ status: 404 }
			)
		);
		const error = await readSchedule("0-1").catch((caught) => caught);
		expect(error).toBeInstanceOf(LibraryError);
		expect(error).toMatchObject({
			status: 404,
			reason: LIBRARY_ERRORS.missing,
		});
		expect(describeError(error)).toBe(
			"This schedule was deleted in another browser."
		);
	});

	it("rejects an incomplete response", async () => {
		vi.stubGlobal("fetch", async () => Response.json({}));
		await expect(readLibrary()).rejects.toThrow("incomplete schedule list");
	});

	it("describes network failures and unknown reasons", () => {
		expect(describeError(new TypeError("Failed to fetch"))).toMatch(
			UNREACHABLE
		);
		expect(
			describeError(new LibraryError(400, "invalid or missing JSON body"))
		).toBe("The kiln refused the change: invalid or missing JSON body.");
		expect(describeError(new LibraryError(500))).toBe("Kiln returned HTTP 500");
	});
});
