import type {
	FiringRecord,
	LastFiring,
} from "@esphome-kiln-controller/contract";
import { stepsHash } from "@esphome-kiln-controller/contract/steps-hash";
import type { QueryClient } from "@tanstack/react-query";
import { useIsMutating, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { firingMutationKey } from "./firing";
import type { RecordedFiring } from "./kiln-state";
import {
	chartIdentity,
	endedIdentity,
	endedRecordKey,
	firingRecordKey,
	isOutcome,
	validStep,
} from "./kiln-state";
import { recordedLine } from "./measured-trace";

// GET /kiln/firing: the temperatures the kiln recorded for a firing and the
// cooling after it (#105). It also supplies the plan and step list, and the last
// firing's name, start details and peak (#126). Live readings, connection and
// firing controls never wait for it or see it fail.

// Copies of the contract's limits: importing them would bundle zod.
// firing-record.test.ts checks they still match.
export const RECORD_LIMITS = {
	firing: { samples: 1800, interval: 60 },
	cooling: { samples: 720, interval: 120 },
	// Firing and cooling together. The kiln can send fewer.
	page: { samples: 480 },
} as const;

/** A firing to read, as /kiln/state reports it: running, or ended. */
export type RecordTarget = RecordedFiring | LastFiring;

function recordIdentity(record: FiringRecord) {
	const { name, steps } = record.schedule;
	return chartIdentity({
		...record,
		schedule: { name, steps_hash: stepsHash(steps) },
	});
}

function matches(record: FiringRecord, firing: RecordTarget) {
	if ("outcome" in firing) {
		return (
			record.id === firing.id &&
			record.ended_at === firing.ended_at &&
			record.outcome === firing.outcome
		);
	}
	return recordIdentity(record) === chartIdentity(firing);
}

type Samples = FiringRecord["samples"];

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

// The kiln counts in unsigned 32-bit seconds. A later time can't be real, and
// one past what a Date holds can't be drawn.
const MAX_SECONDS = 4_294_967_295;

function isWhole(value: unknown, min: number): value is number {
	return (
		Number.isInteger(value) &&
		(value as number) >= min &&
		(value as number) <= MAX_SECONDS
	);
}

function isSamples(value: unknown): value is Samples {
	return (
		Array.isArray(value) &&
		value.every((sample) => sample === null || Number.isFinite(sample))
	);
}

function isCooling(value: unknown) {
	return (
		isObject(value) &&
		isWhole(value.started_after_s, 0) &&
		value.interval_s === RECORD_LIMITS.cooling.interval &&
		isSamples(value.samples)
	);
}

/** The end fields are null together, and nothing cools before the end. */
function hasValidEnd({
	cooling,
	ended_at,
	outcome,
	peak_temperature,
}: Record<string, unknown>) {
	return outcome === null
		? ended_at === null && peak_temperature === null && cooling === null
		: isOutcome(outcome) &&
				isWhole(ended_at, 0) &&
				Number.isFinite(peak_temperature);
}

// One page of a record.
export function isFiringRecord(value: unknown): value is FiringRecord {
	return (
		isObject(value) &&
		isWhole(value.id, 1) &&
		isObject(value.schedule) &&
		typeof value.schedule.name === "string" &&
		Array.isArray(value.schedule.steps) &&
		value.schedule.steps.length > 0 &&
		value.schedule.steps.every(validStep) &&
		Number.isSafeInteger(value.start_temperature) &&
		isWhole(value.started_at, 0) &&
		isWhole(value.interval_s, RECORD_LIMITS.firing.interval) &&
		Number.isInteger(
			Math.log2(value.interval_s / RECORD_LIMITS.firing.interval)
		) &&
		isSamples(value.samples) &&
		(value.cooling === null || isCooling(value.cooling)) &&
		hasValidEnd(value) &&
		typeof value.more === "boolean" &&
		sampleCount(value as FiringRecord) <= RECORD_LIMITS.page.samples
	);
}

/** Whether every sample of a complete record has a time that can be drawn. */
function isDrawable({ cooling, interval_s, samples }: FiringRecord) {
	return (
		samples.length <= RECORD_LIMITS.firing.samples &&
		samples.length * interval_s <= MAX_SECONDS &&
		(!cooling ||
			(cooling.samples.length <= RECORD_LIMITS.cooling.samples &&
				cooling.started_after_s + cooling.samples.length * cooling.interval_s <=
					MAX_SECONDS))
	);
}

/** The kiln answered, but not with this firing's record. Asking again won't help. */
class NoRecordError extends Error {}

async function request(
	firing: RecordTarget,
	since: number,
	signal: AbortSignal
) {
	const response = await fetch(
		`${import.meta.env.VITE_KILN_URL}kiln/firing?since=${since}`,
		{
			cache: "no-store",
			signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
		}
	);
	if (response.status >= 500) {
		throw new Error(`Kiln returned HTTP ${response.status}`);
	}
	const record: unknown = response.ok
		? await response.json().catch(() => null)
		: null;
	// The kiln serves whichever firing it holds now. That can be a newer one
	// than the one this page asked about.
	if (!(isFiringRecord(record) && matches(record, firing))) {
		throw new NoRecordError("No record of this firing");
	}
	return record;
}

/**
 * Where to carry on from. While the firing's end isn't known this asks for
 * the copy's last sample again: getting it back proves the kiln holds as many
 * firing samples as the copy, so any cooling samples start at the first one.
 */
function topUpFrom({ cooling, samples }: FiringRecord) {
	return cooling ? samples.length + cooling.samples.length : samples.length - 1;
}

/**
 * The copy's samples with the ones after them, or null if they don't line up.
 * Everything else comes from the kiln: a running firing's copy knows no end.
 */
function topUp(copy: FiringRecord, tail: FiringRecord): FiringRecord | null {
	if (tail.interval_s !== copy.interval_s) {
		return null;
	}
	if (!copy.cooling) {
		if (tail.samples.length === 0) {
			// The kiln lost its newest samples in a power cut. The copy keeps them.
			return tail.cooling ? null : { ...tail, samples: copy.samples };
		}
		return {
			...tail,
			samples: [
				...copy.samples.slice(0, -1),
				copy.samples.at(-1) ?? tail.samples[0] ?? null,
				...tail.samples.slice(1),
			],
		};
	}
	if (tail.samples.length > 0) {
		return null;
	}
	const { samples } = copy;
	if (!tail.cooling) {
		return { ...tail, samples, cooling: copy.cooling };
	}
	if (tail.cooling.started_after_s !== copy.cooling.started_after_s) {
		return null;
	}
	return {
		...tail,
		samples,
		cooling: {
			...copy.cooling,
			samples: [...copy.cooling.samples, ...tail.cooling.samples],
		},
	};
}

function mergeCooling(
	copy: FiringRecord["cooling"],
	full: FiringRecord["cooling"]
) {
	if (!(copy && full)) {
		return full ?? copy;
	}
	if (copy.started_after_s !== full.started_after_s) {
		return full;
	}
	const length = Math.max(copy.samples.length, full.samples.length);
	return {
		...full,
		samples: Array.from(
			{ length },
			(_, index) => full.samples[index] ?? copy.samples[index] ?? null
		),
	};
}

/** The kiln's whole record, with the samples it lost taken from the copy. */
function merge(copy: FiringRecord, full: FiringRecord): FiringRecord {
	const cooling = mergeCooling(copy.cooling, full.cooling);
	const covered = copy.samples.length * copy.interval_s;
	if (
		full.interval_s < copy.interval_s &&
		full.samples.length * full.interval_s <= covered
	) {
		// The kiln lost its thinned samples, or the whole record.
		return {
			...full,
			interval_s: copy.interval_s,
			samples: copy.samples,
			cooling,
		};
	}
	// Once the firing has ended, the kiln's record runs up to its end.
	const length = full.cooling
		? full.samples.length
		: Math.max(full.samples.length, Math.ceil(covered / full.interval_s));
	return {
		...full,
		cooling,
		samples: Array.from(
			{ length },
			(_, index) =>
				full.samples[index] ??
				// undefined between the copy's samples
				copy.samples[(index * full.interval_s) / copy.interval_s] ??
				null
		),
	};
}

/** Whether a page carries on from the ones before it, of the same firing. */
function follows(pages: FiringRecord, page: FiringRecord) {
	return (
		page.interval_s === pages.interval_s &&
		// The firing can end between pages, but its end can't change.
		(!pages.cooling ||
			page.cooling?.started_after_s === pages.cooling.started_after_s)
	);
}

function append(pages: FiringRecord, page: FiringRecord): FiringRecord {
	return {
		...page,
		samples: [...pages.samples, ...page.samples],
		cooling: page.cooling && {
			...page.cooling,
			samples: [...(pages.cooling?.samples ?? []), ...page.cooling.samples],
		},
	};
}

function sampleCount({ cooling, samples }: FiringRecord) {
	return samples.length + (cooling?.samples.length ?? 0);
}

// For a kiln that misbehaves. The kiln shortens a page to fit a long schedule
// in it, but sends at least 60 samples while more remain, so the longest record
// (1800 + 720) takes at most 42 pages. Each pass over the record gets that many.
export const READ_LIMITS = { pages: 42, restarts: 3 } as const;

/**
 * Every sample from `since` on, or null if the kiln's samples changed under
 * the read, or aren't the ones `copy` has. Asks for one page at a time: the kiln answers one request at a
 * time, and other requests get their turn in between.
 */
async function readPages(
	getPage: (since: number) => Promise<FiringRecord>,
	since: number,
	copy?: FiringRecord
) {
	let pages = await getPage(since);
	const identity = recordIdentity(pages);
	if (
		copy &&
		(pages.interval_s !== copy.interval_s || identity !== recordIdentity(copy))
	) {
		return null;
	}
	for (let count = 1; pages.more; count += 1) {
		if (count >= READ_LIMITS.pages) {
			throw new NoRecordError("Too many pages");
		}
		// biome-ignore lint/performance/noAwaitInLoops: one page at a time, each from where the last ended
		const page = await getPage(since + sampleCount(pages));
		// Another ended firing can match on its id, end and outcome.
		if (recordIdentity(page) !== identity) {
			throw new NoRecordError("No record of this firing");
		}
		if (!follows(pages, page)) {
			return null;
		}
		pages = append(pages, page);
	}
	return pages;
}

async function readRecord(
	firing: RecordTarget,
	copy: FiringRecord | undefined,
	signal: AbortSignal
) {
	const getPage = async (since: number) => {
		signal.throwIfAborted();
		const page = await request(firing, since, signal);
		if (page.more && sampleCount(page) === 0) {
			throw new NoRecordError("A page without samples");
		}
		return page;
	};
	// Without a start time the kiln estimates the length of a power cut, so its
	// times can move relative to the copy's. Its own record replaces the copy.
	const timed = copy && copy.started_at > 0 ? copy : undefined;
	// For an ended firing only the reply can tell whether the copy is its own.
	const kept =
		timed && ("outcome" in firing || matches(timed, firing))
			? timed
			: undefined;
	const from = kept ? Math.max(0, topUpFrom(kept)) : 0;
	if (kept && from > 0) {
		const tail = await readPages(getPage, from, kept);
		const topped = tail && topUp(kept, tail);
		if (topped) {
			return topped;
		}
	}
	for (let restarts = 0; restarts <= READ_LIMITS.restarts; restarts += 1) {
		// biome-ignore lint/performance/noAwaitInLoops: starts again only once the read before it failed
		const full = await readPages(getPage, 0);
		if (full) {
			return kept && recordIdentity(kept) === recordIdentity(full)
				? merge(kept, full)
				: full;
		}
	}
	throw new NoRecordError("The record kept changing");
}

/**
 * Reads the firing's record, only asking for what `copy` doesn't have. A copy
 * of another firing isn't used.
 * Resolves once it has every page, so a partial record is never drawn.
 */
export async function readFiringRecord(
	firing: RecordTarget,
	copy: FiringRecord | undefined,
	signal: AbortSignal
) {
	const record = await readRecord(firing, copy, signal);
	if (!isDrawable(record)) {
		throw new NoRecordError("A record longer than any firing");
	}
	return record;
}

/** A longer gap between readings can hide a sample, so the record is topped up. */
export const TOP_UP_GAP = RECORD_LIMITS.firing.interval * 1000;

/**
 * How often the record is polled while the kiln adds to it, far less often than
 * /kiln/state: two new samples while firing, one while cooling.
 */
export const RECORD_POLL_INTERVAL = 120_000;

/** The cooling rate isn't shown from a record last read longer ago than this. */
export const COOLING_STALE = 300_000;

/**
 * Whether the kiln has stopped adding to the record. It stops for good at its
 * first cooling sample at or below the opening threshold, even if the
 * temperature rises again.
 */
function isFinal(record: FiringRecord | undefined, threshold?: number) {
	return Boolean(
		threshold !== undefined &&
			record?.cooling?.samples.some(
				(sample) => sample !== null && sample <= threshold
			)
	);
}

const runningKey = (id?: number) =>
	[...firingRecordKey, "running", id] as const;

/** The id comes before the rest, to find or clear every one of a firing's. */
function recordKey(firing: RecordTarget | undefined, unbrokenSince: number) {
	if (!firing) {
		return runningKey();
	}
	if ("outcome" in firing) {
		const [id, ...end] = endedIdentity(firing, unbrokenSince);
		return [...endedRecordKey(id), ...end] as const;
	}
	return [...runningKey(firing.id), chartIdentity(firing)] as const;
}

/**
 * The newest timed copy read while a firing with this id ran. It may be another
 * firing's: use it only if the kiln's reply has the same chartIdentity.
 */
function runningCopy(client: QueryClient, id: number) {
	let newest: { at: number; record: FiringRecord } | undefined;
	for (const [queryKey, record] of client.getQueriesData<FiringRecord>({
		queryKey: runningKey(id),
	})) {
		const at = client.getQueryState(queryKey)?.dataUpdatedAt ?? 0;
		if (record && record.started_at > 0 && at > (newest?.at ?? 0)) {
			newest = { at, record };
		}
	}
	return newest?.record;
}

/**
 * The details, plan and measured line from a single complete record. Pass the
 * running or last firing from the newest reading, or undefined if its record
 * isn't needed. An ended firing has nothing to show until its own is read.
 *
 * It reads the record on mount, after a gap in the readings longer than
 * TOP_UP_GAP, when the firing ends, and when an untimed end's readings start a
 * new run, and only while connected. While `recording` it also polls for new
 * samples every RECORD_POLL_INTERVAL, once it has a record and until that's
 * final. A record without a start time would have to be read in full each time,
 * so it isn't polled. A failed poll waits for the next one.
 *
 * A start, stop, resume or discard cancels an unfinished read, which starts
 * again once the action has settled and the kiln is connected. Any failure
 * leaves the line as it was.
 */
export function useFiringRecord(
	firing: RecordTarget | undefined,
	{
		connected,
		recording = false,
		threshold,
		unbrokenSince,
		updatedAt,
	}: {
		connected: boolean;
		/** Whether the kiln is adding samples: it's firing, or cooling after it. */
		recording?: boolean;
		/** The opening threshold in °C, once the firing has ended. */
		threshold?: number;
		/** The start of the current unbroken run of readings. */
		unbrokenSince: number;
		updatedAt: number;
	}
) {
	const client = useQueryClient();
	const known = firing && firing.id > 0 ? firing : undefined;
	const ended = known && "outcome" in known ? known : undefined;
	const timed =
		known && ("outcome" in known ? known.ended_at : known.started_at) > 0;
	const queryKey = recordKey(known, unbrokenSince);
	const identity = known && JSON.stringify(queryKey);
	// Why the newest read was sent. A poll that fails isn't retried.
	const reason = useRef<"needed" | "poll">("needed");
	const { data, dataUpdatedAt, refetch, isFetching, isError } = useQuery({
		queryKey,
		queryFn: async ({ signal }) => {
			if (!known) {
				throw new NoRecordError("No firing to read");
			}
			const record = await readFiringRecord(
				known,
				client.getQueryData<FiringRecord>(queryKey) ??
					(ended && runningCopy(client, ended.id)),
				signal
			);
			// A read sent while the firing ran can be answered after its end. If
			// saving Stop failed the firing can still resume, so its end and cooling
			// are only kept under the end's key. That read asks for all of them.
			return ended
				? record
				: {
						...record,
						outcome: null,
						ended_at: null,
						peak_temperature: null,
						cooling: null,
					};
		},
		// The effect below decides when to read.
		enabled: false,
		staleTime: Number.POSITIVE_INFINITY,
		// The copy can hold samples the kiln lost, so it's kept while the app is
		// open. An untimed firing's key could be a later firing's too.
		gcTime: timed ? Number.POSITIVE_INFINITY : 0,
		networkMode: "always",
		retry: (failures, error) =>
			reason.current === "needed" &&
			failures < 2 &&
			!(error instanceof NoRecordError),
		retryDelay: 5000,
	});

	const acting = useIsMutating({ mutationKey: firingMutationKey }) > 0;
	const lastReading = useRef<{ firing: string; at: number } | null>(null);
	// By the readings' clock, like lastReading.
	const lastAttempt = useRef(0);
	const final = isFinal(data, threshold);
	const polls = Boolean(recording && !final && data && data.started_at > 0);
	const read = useCallback(() => {
		reason.current = "needed";
		void refetch();
	}, [refetch]);
	const poll = useCallback(() => {
		// A read that takes longer than the interval carries on, with its retries.
		if (!client.isFetching({ queryKey: firingRecordKey })) {
			reason.current = "poll";
			void refetch();
		}
	}, [client, refetch]);
	useEffect(() => {
		if (!identity) {
			lastReading.current = null;
			return;
		}
		if (!connected) {
			return;
		}
		// Ask the client too: the action may have started since this render.
		if (acting || client.isMutating({ mutationKey: firingMutationKey }) > 0) {
			return;
		}
		const previous = lastReading.current;
		lastReading.current = { firing: identity, at: updatedAt };
		if (previous?.firing !== identity || updatedAt - previous.at > TOP_UP_GAP) {
			lastAttempt.current = updatedAt;
			read();
		} else if (
			polls &&
			// Either way, in case the browser's clock was set back.
			Math.abs(updatedAt - lastAttempt.current) >= RECORD_POLL_INTERVAL
		) {
			lastAttempt.current = updatedAt;
			poll();
		}
	}, [acting, client, connected, identity, poll, polls, read, updatedAt]);
	// Every firing action cancels a read in flight, so read again after it. Its
	// start is what counts: one sent while disconnected can fail before a render
	// ever sees it pending.
	useEffect(
		() =>
			client.getMutationCache().subscribe(({ mutation, type }) => {
				if (
					type === "added" &&
					mutation.options.mutationKey === firingMutationKey
				) {
					lastReading.current = null;
				}
			}),
		[client]
	);
	// Unmounting cancels a read in flight, so a remount starts over.
	useEffect(
		() => () => {
			lastReading.current = null;
		},
		[]
	);

	// Up to 2520 points, so only worked out again when a read changes them.
	const line = useMemo(() => data && recordedLine(data), [data]);
	return {
		cooling: data?.cooling ?? null,
		/** Whether the kiln has finished recording the cooling. */
		final,
		line,
		/** When the record was last read in full or topped up, 0 if never. */
		readAt: dataUpdatedAt,
		steps: data?.schedule.steps,
		/** The peak is null while the firing runs. */
		summary: data && {
			name: data.schedule.name,
			peak_temperature: data.peak_temperature,
			start_temperature: data.start_temperature,
			started_at: data.started_at,
		},
		loading: Boolean(
			!data && connected && identity && (isFetching || !isError)
		),
		retry:
			connected && identity && isError && !acting && !isFetching
				? () => {
						if (!client.isMutating({ mutationKey: firingMutationKey })) {
							lastAttempt.current = updatedAt;
							read();
						}
					}
				: undefined,
	};
}
