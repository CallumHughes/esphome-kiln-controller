import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import {
	LIBRARY_ERRORS as errors,
	LIBRARY_LIMITS,
	LibraryCreateRequest,
	LibraryDeleteRequest,
	LibraryUpdateRequest,
	SavedSchedule,
} from "@esphome-kiln-controller/contract";
import { z } from "zod";

// Keep tombstones to retain the incarnation when a slot is reused.
const Slots = z
	.array(
		z.strictObject({
			incarnation: z.int().positive().max(4_294_967_295),
			entry: SavedSchedule.nullable(),
		})
	)
	.max(LIBRARY_LIMITS.schedules)
	.refine((slots) => {
		const names = new Set<string>();
		for (const [index, { incarnation, entry }] of slots.entries()) {
			if (!entry) {
				continue;
			}
			if (entry.id !== `${index}-${incarnation}` || names.has(entry.name)) {
				return false;
			}
			names.add(entry.name);
		}
		return true;
	});
type Slots = z.infer<typeof Slots>;

function failure(reason: string, status: 404 | 409 | 422 = 409) {
	return { status, body: { status: "error", reason } };
}

export class ScheduleLibrary {
	#slots: Slots | undefined;
	readonly #file: string | undefined;

	constructor(file?: string) {
		this.#file = file;
		try {
			this.#slots =
				file && existsSync(file)
					? Slots.parse(JSON.parse(readFileSync(file, "utf8")))
					: [];
		} catch {
			// Keep the simulator available without overwriting a damaged library.
			this.#slots = undefined;
		}
	}

	get ready() {
		return this.#slots !== undefined;
	}

	read(id?: string) {
		if (!this.#slots) {
			return failure(errors.storage);
		}
		if (id) {
			const entry = this.#slots.find((slot) => slot.entry?.id === id)?.entry;
			return entry
				? { status: 200 as const, body: entry }
				: failure(errors.missing, 404);
		}
		const schedules = this.#slots.flatMap(({ entry }) =>
			entry
				? [
						{
							id: entry.id,
							revision: entry.revision,
							name: entry.name,
							step_count: entry.schedule.length,
						},
					]
				: []
		);
		return { status: 200 as const, body: { schedules } };
	}

	// No awaits between revision check and commit, even for concurrent POSTs.
	save(id: string | undefined, remove: boolean, body: unknown) {
		if (!this.#slots) {
			return failure(errors.storage);
		}
		const saveSchema = id ? LibraryUpdateRequest : LibraryCreateRequest;
		const schema = remove ? LibraryDeleteRequest : saveSchema;
		const parsed = schema.safeParse(body);
		if (!parsed.success) {
			return failure(parsed.error.issues[0]?.message ?? errors.revision, 422);
		}
		const input = parsed.data;
		const index = this.#slots.findIndex((slot) =>
			id ? slot.entry?.id === id : !slot.entry
		);
		const old = this.#slots[index]?.entry;
		if (id && !old) {
			return failure(errors.missing, 404);
		}
		if (old && (!("revision" in input) || old.revision !== input.revision)) {
			return failure(errors.stale);
		}
		if (!("name" in input)) {
			return this.#commit(index, {
				incarnation: this.#slots[index]?.incarnation ?? 0,
				entry: null,
			});
		}
		if (
			this.#slots.some(
				(slot) =>
					slot.entry && slot.entry.id !== id && slot.entry.name === input.name
			)
		) {
			return failure(errors.duplicate);
		}
		const position = index < 0 ? this.#slots.length : index;
		if (position >= LIBRARY_LIMITS.schedules) {
			return failure(errors.full);
		}
		if (
			old &&
			old.name === input.name &&
			JSON.stringify(old.schedule) === JSON.stringify(input.schedule)
		) {
			return { status: 200 as const, body: old };
		}
		const incarnation =
			(this.#slots[position]?.incarnation ?? 0) + (old ? 0 : 1);
		return this.#commit(position, {
			incarnation,
			entry: {
				id: `${position}-${incarnation}`,
				revision: (old?.revision ?? 0) + 1,
				name: input.name,
				schedule: input.schedule,
			},
		});
	}

	#commit(index: number, slot: Slots[number]) {
		const slots = this.#slots?.slice() ?? [];
		slots[index] = slot;
		if (!Slots.safeParse(slots).success) {
			return failure(errors.storage);
		}
		if (this.#file) {
			try {
				const temp = `${this.#file}.tmp`;
				writeFileSync(temp, JSON.stringify(slots), { flush: true });
				renameSync(temp, this.#file);
			} catch {
				return failure(errors.storage);
			}
		}
		this.#slots = slots;
		return { status: 200 as const, body: slot.entry ?? { status: "ok" } };
	}
}
