import type {
	LibraryCreateRequest,
	SavedSchedule,
	ScheduleLibrary,
	ScheduleStep,
} from "@esphome-kiln-controller/contract";
import type { QueryClient } from "@tanstack/react-query";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

export type ScheduleSummary = ScheduleLibrary["schedules"][number];

// Copies of the contract's values: importing them would bundle zod.
// schedule-library.test.ts checks they still match.
export const LIBRARY_LIMITS = {
	schedules: 20,
	steps: 40,
	nameBytes: 64,
} as const;
export const STEP_LIMITS = {
	ramp: { min: 1, max: 9999 },
	target: { min: 1, max: 1400 },
	hold: { min: 0, max: 43_200 },
} as const;
export const LIBRARY_REASONS = {
	duplicate: "schedule name already exists",
	stale: "schedule revision has changed",
	missing: "schedule not found",
	full: "schedule library is full",
	busy: "schedule library is read-only while firing",
	storage: "schedule storage unavailable",
} as const;

const REVISION_MAX = 4_294_967_295;
const encoder = new TextEncoder();

export function nameBytes(name: string) {
	return encoder.encode(name).length;
}

/** A device or network failure, with the device's `reason` when it sent one. */
export class LibraryError extends Error {
	readonly status: number;
	readonly reason: string | undefined;

	constructor(status: number, reason?: string) {
		super(reason ?? `Kiln returned HTTP ${status}`);
		this.name = "LibraryError";
		this.status = status;
		this.reason = reason;
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function isRevision(value: unknown): value is number {
	return (
		Number.isInteger(value) &&
		(value as number) >= 1 &&
		(value as number) <= REVISION_MAX
	);
}

function isStep(value: unknown): value is ScheduleStep {
	return (
		Array.isArray(value) &&
		value.length === 3 &&
		value.every((part) => Number.isInteger(part))
	);
}

function isSummary(value: unknown): value is ScheduleSummary {
	return (
		isRecord(value) &&
		typeof value.id === "string" &&
		value.id.length > 0 &&
		isRevision(value.revision) &&
		typeof value.name === "string" &&
		Number.isInteger(value.step_count)
	);
}

function isSaved(value: unknown): value is SavedSchedule {
	return (
		isRecord(value) &&
		typeof value.id === "string" &&
		value.id.length > 0 &&
		isRevision(value.revision) &&
		typeof value.name === "string" &&
		Array.isArray(value.schedule) &&
		value.schedule.length > 0 &&
		value.schedule.every(isStep)
	);
}

// Only /kiln/schedules: the library never touches POST /kiln/schedule, which
// starts a firing.
async function send(
	suffix: string,
	body?: unknown,
	signal?: AbortSignal
): Promise<unknown> {
	const timeout = AbortSignal.timeout(10_000);
	const response = await fetch(
		`${import.meta.env.VITE_KILN_URL}kiln/schedules${suffix}`,
		body === undefined
			? {
					cache: "no-store",
					signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
				}
			: {
					method: "POST",
					cache: "no-store",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(body),
					signal: timeout,
				}
	);
	let json: unknown;
	try {
		json = await response.json();
	} catch {
		json = undefined;
	}
	if (!response.ok) {
		const reason =
			isRecord(json) && typeof json.reason === "string"
				? json.reason
				: undefined;
		throw new LibraryError(response.status, reason);
	}
	return json;
}

const path = (id: string) => `/${encodeURIComponent(id)}`;

export async function readLibrary(signal?: AbortSignal) {
	const json = await send("", undefined, signal);
	if (
		!(
			isRecord(json) &&
			Array.isArray(json.schedules) &&
			json.schedules.every(isSummary)
		)
	) {
		throw new Error("Kiln sent an incomplete schedule list");
	}
	return json.schedules;
}

export async function readSchedule(id: string, signal?: AbortSignal) {
	const json = await send(path(id), undefined, signal);
	if (!isSaved(json)) {
		throw new Error("Kiln sent an incomplete schedule");
	}
	return json;
}

async function checkedSave(target: string, body: unknown) {
	const json = await send(target, body);
	if (!isSaved(json)) {
		throw new Error("Kiln sent an incomplete schedule");
	}
	return json;
}

export const libraryKey = ["kiln", "schedules"] as const;
export const scheduleKey = (id: string) => [...libraryKey, id] as const;

export function useScheduleLibrary() {
	return useQuery({
		queryKey: libraryKey,
		queryFn: ({ signal }) => readLibrary(signal),
		retry: false,
		networkMode: "always",
	});
}

export function useSavedSchedule(id: string) {
	return useQuery({
		queryKey: scheduleKey(id),
		queryFn: ({ signal }) => readSchedule(id, signal),
		retry: false,
		networkMode: "always",
	});
}

// Read directly inside the mutation so a browser reporting offline can't
// queue a write for reconnect. Closing the form cancels this read only.
function useScheduleSteps() {
	const pending = useRef<AbortController | null>(null);
	const [isReading, setReading] = useState(false);
	useEffect(() => () => pending.current?.abort(), []);

	async function stepsAt(id: string, revision: number) {
		const controller = new AbortController();
		pending.current = controller;
		setReading(true);
		try {
			const latest = await readSchedule(id, controller.signal);
			controller.signal.throwIfAborted();
			if (latest.revision !== revision) {
				throw new LibraryError(409, LIBRARY_REASONS.stale);
			}
			return latest.schedule;
		} finally {
			pending.current = null;
			setReading(false);
		}
	}
	return { isReading, stepsAt };
}

function refreshAfter(client: QueryClient, error: unknown, id?: string) {
	if (
		error instanceof LibraryError &&
		(error.status === 404 || error.reason === LIBRARY_REASONS.stale)
	) {
		if (id) {
			client.invalidateQueries({ queryKey: scheduleKey(id), exact: true });
		}
		client.invalidateQueries({ queryKey: libraryKey, exact: true });
	}
}

async function saved(client: QueryClient, schedule: SavedSchedule) {
	// A read started before the write can still be returning the old revision.
	const queryKey = scheduleKey(schedule.id);
	await client.cancelQueries({ queryKey, exact: true });
	client.setQueryData(queryKey, schedule);
	client.invalidateQueries({ queryKey: libraryKey, exact: true });
}

export type CreateInput =
	LibraryCreateRequest | { name: string; copyOf: string; revision: number };

/** Saves a new schedule, or a copy of a saved one under a new name. */
export function useCreateSchedule() {
	const client = useQueryClient();
	const { isReading, stepsAt } = useScheduleSteps();
	const mutation = useMutation({
		mutationFn: async (input: CreateInput) => {
			const schedule =
				"copyOf" in input
					? await stepsAt(input.copyOf, input.revision)
					: input.schedule;
			return checkedSave("", { name: input.name, schedule });
		},
		onSuccess: (schedule) => saved(client, schedule),
		onError: (error, input) =>
			refreshAfter(client, error, "copyOf" in input ? input.copyOf : undefined),
		networkMode: "always",
	});
	return { ...mutation, isReading };
}

/** Renames the revision the user saw, keeping its steps. */
export function useRenameSchedule() {
	const client = useQueryClient();
	const { isReading, stepsAt } = useScheduleSteps();
	const mutation = useMutation({
		mutationFn: async (input: {
			id: string;
			revision: number;
			name: string;
		}) => {
			const schedule = await stepsAt(input.id, input.revision);
			return checkedSave(path(input.id), {
				revision: input.revision,
				name: input.name,
				schedule,
			});
		},
		onSuccess: (schedule) => saved(client, schedule),
		onError: (error, input) => refreshAfter(client, error, input.id),
		networkMode: "always",
	});
	return { ...mutation, isReading };
}

/** Saves edited steps and name over the revision the user loaded. */
export function useUpdateSchedule() {
	const client = useQueryClient();
	return useMutation({
		mutationFn: (input: {
			id: string;
			revision: number;
			name: string;
			schedule: ScheduleStep[];
		}) =>
			checkedSave(path(input.id), {
				revision: input.revision,
				name: input.name,
				schedule: input.schedule,
			}),
		onSuccess: (schedule) => saved(client, schedule),
		onError: (error, input) => refreshAfter(client, error, input.id),
		networkMode: "always",
	});
}

/**
 * Drops a deleted schedule from the cache once nothing shows it. Removing it
 * while its page is still open makes that page read it again, get a 404 and
 * report it as deleted in another browser before it navigates away.
 */
function forget(client: QueryClient, id: string) {
	const cache = client.getQueryCache();
	const query = cache.find({ queryKey: scheduleKey(id), exact: true });
	if (!query) {
		return;
	}
	if (query.getObserversCount() === 0) {
		cache.remove(query);
		return;
	}
	const unsubscribe = cache.subscribe((event) => {
		if (
			event.type === "observerRemoved" &&
			event.query === query &&
			query.getObserversCount() === 0
		) {
			unsubscribe();
			cache.remove(query);
		}
	});
}

export function useDeleteSchedule() {
	const client = useQueryClient();
	return useMutation({
		mutationFn: async (input: { id: string; revision: number }) => {
			await send(`${path(input.id)}/delete`, { revision: input.revision });
		},
		onSuccess: (_, input) => {
			client.setQueryData<ScheduleSummary[]>(libraryKey, (list) =>
				list?.filter((entry) => entry.id !== input.id)
			);
			forget(client, input.id);
			client.invalidateQueries({ queryKey: libraryKey, exact: true });
		},
		onError: (error, input) => refreshAfter(client, error, input.id),
		networkMode: "always",
	});
}

/** Why `name` can't be saved, or undefined. `ownId` is the schedule being renamed. */
export function nameError(
	name: string,
	existing: readonly ScheduleSummary[],
	ownId?: string
): string | undefined {
	const trimmed = name.trim();
	if (!trimmed) {
		return "Enter a name.";
	}
	if (trimmed.includes("\0") || !trimmed.isWellFormed()) {
		return "Remove unsupported characters from the name.";
	}
	if (nameBytes(trimmed) > LIBRARY_LIMITS.nameBytes) {
		return `Shorten the name. It can use up to ${LIBRARY_LIMITS.nameBytes} bytes, so fewer characters with accents or emoji.`;
	}
	if (existing.some((entry) => entry.name === trimmed && entry.id !== ownId)) {
		return "A schedule with this name already exists.";
	}
}

function truncateBytes(text: string, bytes: number) {
	let result = "";
	for (const character of text) {
		if (nameBytes(result + character) > bytes) {
			break;
		}
		result += character;
	}
	return result.trimEnd();
}

const COPY_SUFFIX = / copy(?: [1-9]\d*)?$/u;

/**
 * "Bisque copy", then "Bisque copy 2" and so on, within the name limit.
 * Copying a copy numbers it from the same base: "Bisque copy" gives
 * "Bisque copy 2", not "Bisque copy copy".
 */
export function copyName(name: string, existing: readonly ScheduleSummary[]) {
	const base = name.replace(COPY_SUFFIX, "") || name;
	// The source counts as taken even before the library has loaded.
	const taken = new Set([name, ...existing.map((entry) => entry.name)]);
	for (let number = 1; ; number += 1) {
		const suffix = number === 1 ? " copy" : ` copy ${number}`;
		const candidate = `${truncateBytes(base, LIBRARY_LIMITS.nameBytes - nameBytes(suffix))}${suffix}`;
		if (!taken.has(candidate)) {
			return candidate;
		}
	}
}

export type StepField = keyof typeof STEP_LIMITS;

const DIGITS = /^\d+$/u;

/** Why `value` isn't a valid step field, or undefined. */
export function stepError(field: StepField, value: string): string | undefined {
	const { min, max } = STEP_LIMITS[field];
	const text = value.trim();
	const number = Number(text);
	// Digits only, so "1e3", "0x10" and "12.0" aren't read as numbers.
	if (!DIGITS.test(text) || number < min || number > max) {
		return `Use ${min} to ${max}.`;
	}
}

/** The kiln refused a name already in use, which belongs next to the name field. */
export function isDuplicateName(error: unknown) {
	return (
		error instanceof LibraryError && error.reason === LIBRARY_REASONS.duplicate
	);
}

/** What to tell the user about a failed request. */
export function describeError(error: unknown) {
	if (!(error instanceof LibraryError)) {
		return error instanceof Error && error.message.startsWith("Kiln sent")
			? error.message
			: "Could not reach the kiln. Check the connection and try again.";
	}
	switch (error.reason) {
		case LIBRARY_REASONS.busy:
			return "The kiln is firing or heating, so saved schedules can't be changed. Try again when the kiln is off.";
		case LIBRARY_REASONS.stale:
			return "This schedule was changed in another browser. Load the latest version before trying again.";
		case LIBRARY_REASONS.missing:
			return "This schedule was deleted in another browser.";
		case LIBRARY_REASONS.full:
			return `The library is full. Delete a schedule to make room for more than ${LIBRARY_LIMITS.schedules}.`;
		case LIBRARY_REASONS.duplicate:
			return "A schedule with this name already exists.";
		case LIBRARY_REASONS.storage:
			return "The kiln's schedule storage is unavailable. Saved schedules can't be changed until it is repaired.";
		default:
			return error.reason
				? `The kiln refused the change: ${error.reason}.`
				: error.message;
	}
}
