import type {
	KilnState,
	ScheduleStep,
} from "@esphome-kiln-controller/contract";
import {
	Crosshair,
	Info,
	Layers,
	Play,
	PowerOff,
	Square,
	Thermometer,
	Trash2,
	TriangleAlert,
	WifiOff,
} from "lucide-react";
import {
	useCallback,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { useArrival } from "@/lib/arrival";
import {
	coolingFinish,
	coolingRate,
	describeCoolingRate,
} from "@/lib/cooling-rate";
import {
	COOLING_STALE,
	RECORD_LIMITS,
	useFiringRecord,
} from "@/lib/firing-record";
import { chartIdentity, endedIdentity, useKilnState } from "@/lib/kiln-state";
import type { MeasuredPoint, RecordedLine, Sample } from "@/lib/measured-trace";
import { liveTail, useMeasuredTrace } from "@/lib/measured-trace";
import { describeCheckpoint, describeResetReason } from "@/lib/recovery";
import {
	formatDuration,
	remainingSeconds,
	schedulePlot,
} from "@/lib/schedule-plot";
import { ChartBoundary } from "./chart-boundary";
import {
	DiscardFiringDialog,
	RecoveryReasons,
	ResumeFiringDialog,
	StopFiringDialog,
} from "./firing-dialogs";
import { MarkedScheduleProfile } from "./marked-schedule-profile";
import { touch } from "./schedule-dialogs";

function Temperature({
	note,
	value,
	target = false,
}: {
	note?: string;
	value?: number | null;
	target?: boolean;
}) {
	const Icon = target ? Crosshair : Thermometer;
	return (
		<Card>
			<CardHeader>
				<CardTitle>
					<h2 className="flex items-center gap-2">
						<Icon aria-hidden size={20} />
						{target ? "Target temperature" : "Current temperature"}
					</h2>
				</CardTitle>
			</CardHeader>
			<CardContent>
				<div className="flex min-h-16 items-center gap-2 font-semibold tabular-nums">
					{typeof value === "number" ? (
						<>
							<span className="text-5xl tracking-tight sm:text-6xl">
								{value.toFixed(1)}
							</span>
							<span className="text-2xl">°C</span>
						</>
					) : (
						<span className="text-xl">
							{value === null ? "Sensor not ready" : "—"}
						</span>
					)}
				</div>
				{/* Not a live region: it changes every few minutes. */}
				{note ? (
					<p className="text-muted-foreground text-sm tabular-nums">{note}</p>
				) : null}
			</CardContent>
		</Card>
	);
}

// Within this the kiln is on plan: the setpoint ramps one tick at a time and
// the two clocks can differ by a few seconds.
const BEHIND_TOLERANCE = 60_000;

function FinishTime({ at }: { at: Date }) {
	return <time dateTime={at.toISOString()}>{at.toLocaleString()}</time>;
}

function FinishEstimate({
	planned,
	remaining,
	updatedAt,
}: {
	planned: Date | null;
	remaining: number;
	updatedAt: number;
}) {
	if (!planned) {
		return (
			<p className="text-muted-foreground text-sm">
				The kiln clock was not synced at the start of this firing. The estimated
				finish, elapsed time and measured temperature on the chart are
				unavailable.
			</p>
		);
	}
	// The kiln can't finish before its setpoint has ramped through the rest of
	// the schedule, so a slow kiln moves the finish past the plan.
	const earliest = new Date(updatedAt + remaining * 1000);
	if (updatedAt >= planned.getTime()) {
		return (
			<p>
				Firing is taking longer than estimated.
				{remaining > 0 ? (
					<>
						{" "}
						Finish no earlier than <FinishTime at={earliest} />
					</>
				) : null}
			</p>
		);
	}
	if (earliest.getTime() > planned.getTime() + BEHIND_TOLERANCE) {
		return (
			<p>
				Behind the plan · finish no earlier than <FinishTime at={earliest} />
			</p>
		);
	}
	return (
		<p>
			Estimated finish · <FinishTime at={planned} />
		</p>
	);
}

function FiringPlan({
	confirmed,
	recorded,
	steps,
	state,
	updatedAt,
}: {
	confirmed: boolean;
	recorded?: RecordedLine;
	steps: ScheduleStep[];
	state: KilnState;
	updatedAt: number;
}) {
	const { start_temperature, started_at, step } = state;
	// The same plan and markers across polls.
	const plot = useMemo(
		() => schedulePlot(steps, start_temperature),
		[steps, start_temperature]
	);
	const duration = plot.durationSeconds;
	const finished = step === steps.length;
	const finish = new Date((started_at + duration) * 1000);
	const timed = started_at > 0 && Number.isFinite(finish.getTime());
	// A successful poll updates elapsed time. Failed
	// requests leave both the reading and its timestamp unchanged. A cached
	// reading from an earlier visit is too old to time the firing by.
	const current = confirmed && !finished;
	const elapsed = Math.max(0, (updatedAt - started_at * 1000) / 1000);
	// The reading is placed at the time this browser received it. Elapsed time
	// and the finish estimate already compare the two clocks the same way.
	const latest: Sample | undefined =
		timed && current && typeof state.temperature === "number"
			? { seconds: elapsed, measured: state.temperature }
			: undefined;
	const live = useMeasuredTrace(latest, duration);
	// Without a start time the record can't be placed in time or told apart
	// from an earlier firing with the same identity.
	const line = timed ? recorded : undefined;
	const measured = liveTail(line, live);
	return (
		<div className="grid min-w-0 gap-3">
			<div className="flex flex-wrap justify-between gap-x-4 gap-y-1 text-sm tabular-nums">
				<span>Estimated duration · {formatDuration(duration)}</span>
				{current && duration > 0 ? (
					<FinishEstimate
						planned={timed ? finish : null}
						remaining={remainingSeconds(
							steps,
							step,
							start_temperature,
							state.target_temperature
						)}
						updatedAt={updatedAt}
					/>
				) : null}
			</div>
			{duration > 0 ? (
				<>
					{timed && current ? (
						<span className="text-sm tabular-nums">
							Elapsed · {formatDuration(elapsed)}
						</span>
					) : null}
					<ChartBoundary>
						<MarkedScheduleProfile
							{...plot}
							latest={latest}
							measured={measured.length ? measured : undefined}
							recorded={line?.points}
							startedAt={timed ? started_at : undefined}
						/>
					</ChartBoundary>
				</>
			) : (
				<p>Already at the target temperature with no hold.</p>
			)}
		</div>
	);
}

function StepList({
	current,
	steps,
}: {
	current?: number;
	steps: ScheduleStep[];
}) {
	return (
		<ol aria-label="Schedule steps" className="divide-y border-t">
			{steps.map(([ramp, target, hold], index) => (
				<li
					aria-current={index === current ? "step" : undefined}
					className="aria-[current=step]:bg-muted grid grid-cols-2 gap-2 p-3 tabular-nums aria-[current=step]:font-semibold sm:grid-cols-4"
					// biome-ignore lint/suspicious/noArrayIndexKey: The step number identifies a fixed position in a read-only firing.
					key={index}
				>
					<span>Step {index + 1}</span>
					<span>{ramp} °C/h</span>
					<span>Target {target} °C</span>
					<span>Hold {hold} min</span>
				</li>
			))}
		</ol>
	);
}

function degrees(value: number) {
	return `${value.toFixed(1)} °C`;
}

/**
 * A firing a reset interrupted, kept with the heater off for the user to
 * resume or discard (#55). Shown in place of "No schedule running".
 */
function InterruptedFiring({
	connected,
	onDiscard,
	onResume,
	state,
}: {
	connected: boolean;
	onDiscard: () => void;
	onResume: () => void;
	state: KilnState & { recovery: NonNullable<KilnState["recovery"]> };
}) {
	const { recovery, temperature } = state;
	const { checkpoint, offline_seconds, schedule, started_at } = recovery;
	const reasons = useId();
	const rows: [string, string][] = [
		["Stopped at", describeCheckpoint(recovery)],
		[
			"Temperature at the checkpoint",
			checkpoint ? degrees(checkpoint.temperature) : "Unknown",
		],
		[
			"Temperature now",
			temperature === null ? "Sensor not ready" : degrees(temperature),
		],
		[
			"Offline for",
			offline_seconds === null ? "Unknown" : formatDuration(offline_seconds),
		],
		["Why it stopped", describeResetReason(recovery.reset_reason)],
	];
	return (
		<Card className="min-w-0">
			<CardHeader>
				<CardTitle>
					<h2 className="flex items-center gap-2">
						<PowerOff aria-hidden size={20} />
						Interrupted firing
					</h2>
				</CardTitle>
				<CardAction>
					<Badge variant="secondary">Heater off</Badge>
				</CardAction>
			</CardHeader>
			<CardContent className="grid gap-4">
				<div className="grid gap-1">
					<h3 className="text-2xl font-semibold wrap-anywhere">
						{schedule.name || "Unnamed schedule"}
					</h3>
					<p className="text-muted-foreground text-sm">
						The kiln restarted during this firing
						{started_at > 0 ? (
							<>
								{" "}
								(started{" "}
								<time dateTime={new Date(started_at * 1000).toISOString()}>
									{new Date(started_at * 1000).toLocaleString()}
								</time>
								)
							</>
						) : null}
						. The heater stays off until you resume or discard it.
					</p>
				</div>
				<dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
					{rows.map(([term, detail]) => (
						<div className="contents" key={term}>
							<dt className="text-muted-foreground">{term}</dt>
							<dd className="tabular-nums">{detail}</dd>
						</div>
					))}
				</dl>
				{recovery.eligible ? null : (
					<RecoveryReasons id={reasons} reasons={recovery.reasons} />
				)}
				<div className="grid grid-cols-2 gap-2 sm:flex">
					<Button
						aria-describedby={recovery.eligible ? undefined : reasons}
						className={touch}
						disabled={!(connected && recovery.eligible)}
						onClick={onResume}
					>
						<Play aria-hidden data-icon="inline-start" />
						Resume firing
					</Button>
					{/* Stays enabled while disconnected, like Stop firing. */}
					<Button className={touch} onClick={onDiscard} variant="outline">
						<Trash2 aria-hidden data-icon="inline-start" />
						Discard
					</Button>
				</div>
				<StepList current={checkpoint?.step} steps={schedule.steps} />
			</CardContent>
		</Card>
	);
}

type Connection = "connecting" | "reconnecting" | "connected" | "disconnected";

const CONNECTION_LABELS: Record<Connection, string> = {
	connecting: "Connecting…",
	reconnecting: "Reconnecting…",
	connected: "Connected",
	disconnected: "Disconnected",
};

// Why Stop shows while the page can't confirm the kiln's state. A stop
// request is sent once and never retried.
const UNCONFIRMED_STOP_NOTES: Partial<Record<Connection, string>> = {
	reconnecting:
		"Waiting for the kiln to respond. Stop stays available in case it's firing.",
	disconnected:
		"The kiln isn't responding, so a stop request may not reach it. It's sent once and not retried.",
};

/**
 * Whether Status offers Stop firing. `state` is the firing to show: the
 * reading, unless it's idle and no successful poll since mount confirms it.
 *
 * - Connected: only while a firing runs.
 * - Reconnecting (a cached reading, the first poll in flight): always. A
 *   cached idle reading can predate a start acknowledged moments ago.
 * - Disconnected: always, with or without a reading. A failed poll doesn't
 *   prove a stop can't arrive (ESPHome answers `{}` when the state overflows
 *   its buffer), and a stale page must never block a stop.
 * - Connecting (no reading yet, the first poll in flight): not yet. Nothing
 *   on the page has said a firing runs, so no Stop is lost. Stop appears as
 *   soon as that poll reports a firing or fails.
 */
function offersStop(connection: Connection, state?: KilnState) {
	if (connection === "connecting") {
		return false;
	}
	return !state || state.running;
}

type OpeningState = NonNullable<KilnState["opening"]>;

/** The opening advisory's phase, "unknown" once its reading has expired. */
function useOpeningPhase(
	opening: KilnState["opening"] | undefined,
	expiresAt: number
) {
	// Check the original deadline on mount too, including returns from another page.
	const subscribe = useCallback(
		(notify: () => void) => {
			const remaining = expiresAt - Date.now();
			if (remaining <= 0) {
				return () => undefined;
			}
			const timer = setTimeout(notify, remaining);
			return () => clearTimeout(timer);
		},
		[expiresAt]
	);
	const fresh = useSyncExternalStore(subscribe, () => Date.now() < expiresAt);
	return fresh ? opening?.phase : opening && "unknown";
}

function Opening({
	coolAt,
	opening,
	phase,
}: {
	/** A rough estimate, for information only: the phase never depends on it. */
	coolAt?: Date;
	opening: OpeningState;
	phase: OpeningState["phase"];
}) {
	const messages = {
		cooling: ["Cooling", "Heater off. Keep the kiln closed."],
		ready: [
			"Ready to open",
			"Heater off. Follow your kiln’s opening instructions.",
		],
		unknown: [
			"Opening status unavailable",
			"Waiting for a valid reading and confirmation that the heater is off.",
		],
		idle: ["Idle", "Heater off."],
	};
	const [title, detail] = messages[phase];
	const cooling = phase === "cooling";
	return (
		<Card variant={cooling ? "warning" : "default"}>
			<CardHeader>
				<CardTitle>
					<h2 aria-live="polite" className="flex items-center gap-2 text-xl">
						{cooling ? (
							<TriangleAlert aria-label="Warning" role="img" size={20} />
						) : null}
						{title}
					</h2>
				</CardTitle>
			</CardHeader>
			<CardContent className="grid gap-1">
				<p>{detail}</p>
				{/* The estimate names the threshold too, so only one of them shows. Not
				a live region: it can change every few minutes. */}
				{cooling && coolAt ? (
					<p className="tabular-nums">
						Estimated to reach {opening.ready_temperature} °C ·{" "}
						<FinishTime at={coolAt} />
					</p>
				) : (
					<p className={cooling ? undefined : "text-muted-foreground"}>
						Advisory opening threshold · {opening.ready_temperature} °C
					</p>
				)}
			</CardContent>
		</Card>
	);
}

type LastFiringSummary = NonNullable<KilnState["last_firing"]>;

const { cooling: COOLING } = RECORD_LIMITS;

type PlanRecord = ReturnType<typeof useFiringRecord>;
type RecordSummary = NonNullable<PlanRecord["summary"]>;

/** Live readings since the firing's end, on the plan's axis from its start. */
function sinceStart(
	live: readonly MeasuredPoint[],
	{ ended_at }: LastFiringSummary,
	{ started_at }: RecordSummary
) {
	// There are none without the end's time.
	if (started_at === 0) {
		return [];
	}
	const duration = ended_at - started_at;
	return live.map((point) => ({
		...point,
		seconds: point.seconds + duration,
	}));
}

/**
 * The last firing's plan with what the kiln recorded: the firing, then its
 * cooling. Draws nothing without a sample.
 */
function LastFiringChart({
	final,
	last,
	live,
	recorded,
	steps,
	summary,
}: {
	/** Whether the kiln has finished recording the cooling. */
	final: boolean;
	last: LastFiringSummary;
	/** In seconds since the firing's end. */
	live: readonly MeasuredPoint[];
	recorded?: RecordedLine;
	steps: ScheduleStep[];
	summary: RecordSummary;
}) {
	const { start_temperature, started_at } = summary;
	const plot = useMemo(
		() => schedulePlot(steps, start_temperature),
		[steps, start_temperature]
	);
	const end = recorded?.points.at(-1);
	if (!(recorded && end)) {
		return null;
	}
	// Readings from after the kiln stopped recording, maybe hours later, say
	// nothing about the cooling.
	const measured = final
		? []
		: liveTail(recorded, sinceStart(live, last, summary));
	const newest = measured.at(-1) ?? end;
	// The kiln can be cooling before the record says the firing ended.
	const coolingFrom =
		recorded.coolingFrom ??
		measured.find(({ seconds }) => seconds > end.seconds)?.seconds;
	return (
		<MarkedScheduleProfile
			{...plot}
			coolingFrom={coolingFrom}
			latest={newest.measured === null ? undefined : newest}
			measured={measured.length ? measured : undefined}
			recorded={recorded.points}
			startedAt={started_at > 0 ? started_at : undefined}
		/>
	);
}

/**
 * The recorded cooling while it's recent enough to say how the kiln is cooling
 * now, else null. The rate and the estimated time both come from it. They're
 * informational only: nothing else on the page depends on them.
 */
function currentCooling(
	{ cooling, final, readAt, summary }: PlanRecord,
	connected: boolean,
	updatedAt: number
) {
	const current =
		connected &&
		!final &&
		summary &&
		summary.started_at > 0 &&
		// Either way, in case the browser's clock was set back.
		Math.abs(updatedAt - readAt) <= COOLING_STALE;
	return current ? cooling : null;
}

// What a missing record leaves out: a running firing's steps, or everything
// but how and when the last one ended.
const MISSING = {
	steps: {
		loading: "Loading schedule steps…",
		retry: "Retry loading steps",
		unavailable: "Schedule steps unavailable.",
	},
	details: {
		loading: "Loading firing details…",
		retry: "Retry loading details",
		unavailable: "Firing details unavailable.",
	},
} as const;

function MissingRecord({
	missing,
	onRetry,
	record,
}: {
	missing: keyof typeof MISSING;
	onRetry: () => void;
	record: PlanRecord;
}) {
	const { retry } = record;
	const text = MISSING[missing];
	const handleRetry = useCallback(() => {
		retry?.();
		onRetry();
	}, [onRetry, retry]);
	if (record.loading) {
		return <p className="text-muted-foreground text-sm">{text.loading}</p>;
	}
	return (
		<div className="flex flex-wrap items-center gap-3">
			<p className="text-muted-foreground text-sm">{text.unavailable}</p>
			{retry ? (
				<Button className={touch} onClick={handleRetry} variant="outline">
					{text.retry}
				</Button>
			) : null}
		</div>
	);
}

function localDate(seconds: number) {
	return seconds ? new Date(seconds * 1000).toLocaleString() : "Unknown";
}

/**
 * How and when it ended come from `last`, the kiln's state. Everything else
 * waits for its record. Key it by `endedIdentity`: the live readings belong to
 * one cooling.
 */
function LastFiring({
	connected,
	last,
	onRetry,
	record,
	state,
	updatedAt,
}: {
	connected: boolean;
	last: LastFiringSummary;
	onRetry: () => void;
	record: PlanRecord;
	state: KilnState;
	updatedAt: number;
}) {
	// The record is only polled every 2 minutes, so live readings carry the
	// line on while the kiln cools, up to the first at or below the opening
	// threshold. Kept here rather than in the chart, so none are missed while the
	// record is on its way. Only the record has the start, so until it's drawn
	// they're timed from the end, which must be known. They're negative if the
	// browser's clock is behind.
	const { opening } = state;
	const threshold = opening?.ready_temperature;
	const reading: Sample | undefined =
		connected &&
		last.ended_at > 0 &&
		(opening?.phase === "cooling" || opening?.phase === "ready") &&
		typeof state.temperature === "number"
			? {
					seconds: updatedAt / 1000 - last.ended_at,
					measured: state.temperature,
				}
			: undefined;
	const live = useMeasuredTrace(
		reading,
		COOLING.samples * COOLING.interval,
		threshold
	);
	const outcomes = {
		completed: "Completed",
		cancelled: "Cancelled",
		fault: "Fault shutdown",
	};
	const { steps, summary } = record;
	const rows = [["Ended", localDate(last.ended_at)]];
	if (summary) {
		rows.unshift(["Started", localDate(summary.started_at)]);
		rows.push(["Start temperature", degrees(summary.start_temperature)]);
		if (summary.peak_temperature !== null) {
			rows.push(["Peak temperature", degrees(summary.peak_temperature)]);
		}
	}
	return (
		<Card className="min-w-0">
			<CardHeader>
				<CardTitle>
					<h2 className="flex items-center gap-2">
						<Layers aria-hidden size={20} />
						Last firing
					</h2>
				</CardTitle>
				<CardAction>
					<Badge
						variant={last.outcome === "fault" ? "destructive" : "secondary"}
					>
						{outcomes[last.outcome]}
					</Badge>
				</CardAction>
			</CardHeader>
			<CardContent className="grid gap-4">
				{summary ? (
					<h3 className="text-2xl font-semibold wrap-anywhere">
						{summary.name || "Unnamed schedule"}
					</h3>
				) : null}
				<dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
					{rows.map(([term, detail]) => (
						<div className="contents" key={term}>
							<dt className="text-muted-foreground">{term}</dt>
							<dd className="tabular-nums">{detail}</dd>
						</div>
					))}
				</dl>
				{steps && summary ? (
					<>
						<ChartBoundary>
							<LastFiringChart
								final={record.final}
								last={last}
								live={live}
								recorded={record.line}
								steps={steps}
								summary={summary}
							/>
						</ChartBoundary>
						<StepList steps={steps} />
					</>
				) : (
					<MissingRecord missing="details" onRetry={onRetry} record={record} />
				)}
			</CardContent>
		</Card>
	);
}

function StopControl({
	connection,
	onStop,
	state,
}: {
	connection: Connection;
	onStop: () => void;
	state?: KilnState;
}) {
	const note = UNCONFIRMED_STOP_NOTES[connection];
	const noteId = useId();
	return (
		<div className="grid gap-2">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<h3 className="text-2xl font-semibold wrap-anywhere">
					{state
						? state.schedule.name || "Unnamed schedule"
						: "Firing status unknown"}
				</h3>
				{/* Never disabled: a stale page must never block a stop. */}
				<Button
					aria-describedby={note ? noteId : undefined}
					className={touch}
					onClick={onStop}
					variant="destructive"
				>
					<Square aria-hidden data-icon="inline-start" />
					Stop firing
				</Button>
			</div>
			{note ? (
				<p className="text-muted-foreground text-sm" id={noteId}>
					{note}
				</p>
			) : null}
		</div>
	);
}

function progress(
	state: KilnState | undefined,
	steps: ScheduleStep[] | undefined
) {
	if (
		!(state?.running && steps) ||
		state.step < 0 ||
		state.step > steps.length
	) {
		return null;
	}
	return state.step === steps.length
		? "Finished"
		: `Step ${state.step + 1} of ${steps.length}`;
}

function Firing({
	confirmed,
	connection,
	onRetry,
	onStop,
	record,
	state,
	unbrokenSince,
	updatedAt,
}: {
	confirmed: boolean;
	connection: Connection;
	onRetry: () => void;
	onStop: () => void;
	record: PlanRecord;
	state?: KilnState;
	unbrokenSince: number;
	updatedAt: number;
}) {
	const { steps } = record;
	const badge = progress(state, steps);
	if (state?.last_firing) {
		return (
			<LastFiring
				connected={connection === "connected"}
				key={endedIdentity(state.last_firing, unbrokenSince).join(" ")}
				last={state.last_firing}
				onRetry={onRetry}
				record={record}
				state={state}
				updatedAt={updatedAt}
			/>
		);
	}
	return (
		<Card className="min-w-0">
			<CardHeader>
				<CardTitle>
					<h2 className="flex items-center gap-2">
						<Layers aria-hidden size={20} />
						Firing schedule
					</h2>
				</CardTitle>
				{badge ? (
					<CardAction>
						<Badge variant="secondary">{badge}</Badge>
					</CardAction>
				) : null}
			</CardHeader>
			<CardContent className="grid gap-4">
				{offersStop(connection, state) ? (
					<StopControl connection={connection} onStop={onStop} state={state} />
				) : null}
				{connection === "connecting" ? (
					<p className="text-xl font-semibold">Waiting for the kiln…</p>
				) : null}
				{state && !state.running ? (
					<p className="text-xl font-semibold">No schedule running</p>
				) : null}
				{state?.running && !steps ? (
					<MissingRecord missing="steps" onRetry={onRetry} record={record} />
				) : null}
				{state?.running && steps ? (
					<>
						{badge ? (
							<FiringPlan
								confirmed={confirmed}
								key={chartIdentity(state)}
								recorded={record.line}
								state={state}
								steps={steps}
								updatedAt={updatedAt}
							/>
						) : (
							<p className="text-muted-foreground text-sm">
								This UI can't draw the plan for this firing. The kiln sent
								values outside the limits it knows.
							</p>
						)}
						<StepList current={state.step} steps={steps} />
					</>
				) : null}
			</CardContent>
		</Card>
	);
}

type Confirm = "stop" | "resume" | "discard";

function useStatusReading() {
	const { data, dataUpdatedAt, isSuccess, isFetchedAfterMount, isStale } =
		useKilnState();
	const state = data?.state;
	// The app shell keeps polling on other pages, so a return visit usually
	// finds a live reading (see LIVE_READING_LIMIT) and shows it at once.
	// Older readings, readings from before a start or stop, and cached errors
	// say nothing certain about the kiln now: until a request made since this
	// page mounted answers, they're shown as last known and never as
	// "Disconnected".
	const connected = isSuccess && !isStale && !data?.resumed;
	const confirmed = isSuccess ? connected : isFetchedAfterMount;
	// A retry without a reading goes back to pending until the kiln responds,
	// so test for a successful reading rather than an error.
	const disconnected = isFetchedAfterMount && !isSuccess;
	// An old idle reading can predate an acknowledged start. Keep Stop
	// available until a successful poll actually confirms the kiln is idle.
	// An interrupted firing stays on show while disconnected, with Discard,
	// which also stops a firing. Resume marks the cached reading as obsolete.
	const current = data?.resumed ? undefined : state;
	const firing =
		current?.running || current?.recovery || connected ? current : undefined;
	let connection: Connection = "connected";
	if (!confirmed) {
		connection = state ? "reconnecting" : "connecting";
	} else if (disconnected) {
		connection = "disconnected";
	}
	return {
		connected,
		confirmed,
		connection,
		dataUpdatedAt,
		disconnected,
		firing,
		openingExpiresAt: data?.openingExpiresAt ?? 0,
		state,
		unbrokenSince: data?.unbrokenSince ?? 0,
	};
}

/**
 * The firing's record, the opening phase, what to say about the cooling rate
 * and when the kiln should be cool enough to open. One read of the record
 * serves every card.
 */
function useStatusRecord({
	connected,
	dataUpdatedAt,
	firing,
	openingExpiresAt,
	state,
	unbrokenSince,
}: ReturnType<typeof useStatusReading>) {
	const phase = useOpeningPhase(state?.opening, openingExpiresAt);
	// Undefined while an interrupted firing is shown: its card has its own steps.
	const recorded = firing?.running ? firing : firing?.last_firing;
	const record = useFiringRecord(recorded ?? undefined, {
		connected,
		recording: Boolean(firing?.running) || phase === "cooling",
		threshold: firing?.opening?.ready_temperature,
		unbrokenSince,
		updatedAt: dataUpdatedAt,
	});
	// From the last known state, so a lost connection says the rate is
	// unavailable for as long as the kiln still counts as cooling.
	const opening = state?.opening;
	if (!(state?.last_firing && opening && phase === "cooling")) {
		return { phase, record };
	}
	const cooling = currentCooling(record, connected, dataUpdatedAt);
	const { summary } = record;
	return {
		coolAt:
			summary &&
			coolingFinish(cooling, summary.started_at, {
				startTemperature: summary.start_temperature,
				threshold: opening.ready_temperature,
			}),
		cooling: describeCoolingRate(coolingRate(cooling)),
		phase,
		record,
	};
}

export function Status() {
	const reading = useStatusReading();
	const {
		connected,
		confirmed,
		connection,
		dataUpdatedAt,
		disconnected,
		firing,
		state,
		unbrokenSince,
	} = reading;
	const [confirm, setConfirm] = useState<Confirm | null>(null);
	const openStop = useCallback(() => setConfirm("stop"), []);
	const openResume = useCallback(() => setConfirm("resume"), []);
	const openDiscard = useCallback(() => setConfirm("discard"), []);
	const closeConfirm = useCallback(() => setConfirm(null), []);
	// Starting a firing on a schedule's page, or stopping, resuming or
	// discarding it here, or retrying its steps or details, removes the button
	// that had focus, so focus the page's heading instead.
	const heading = useRef<HTMLHeadingElement>(null);
	const focusHeading = useCallback(() => heading.current?.focus(), []);
	const started = useArrival("started");
	useEffect(() => {
		if (started) {
			focusHeading();
		}
	}, [focusHeading, started]);
	const interrupted = firing && !firing.running ? firing.recovery : null;
	const { coolAt, cooling, phase, record } = useStatusRecord(reading);
	return (
		<>
			<div className="flex items-center justify-between gap-2">
				<h1
					className="text-3xl font-semibold tracking-tight outline-none"
					ref={heading}
					tabIndex={-1}
				>
					Status
				</h1>
				<Badge
					role="status"
					variant={disconnected ? "destructive" : "secondary"}
				>
					{CONNECTION_LABELS[connection]}
				</Badge>
			</div>
			{!confirmed && state ? (
				<Alert role="note">
					<Info aria-hidden />
					<AlertTitle>
						Showing the last known readings until the kiln responds.
					</AlertTitle>
				</Alert>
			) : null}
			{disconnected ? (
				<Alert variant="destructive">
					<WifiOff aria-hidden />
					<AlertTitle>Could not reach the kiln.</AlertTitle>
					<AlertDescription>
						{state ? "Showing the last known readings. " : null}Retrying
						automatically.
					</AlertDescription>
				</Alert>
			) : null}
			<div className="grid gap-4 sm:grid-cols-2 sm:gap-6">
				<Temperature note={cooling} value={state?.temperature} />
				{firing?.opening && phase && firing.opening.phase !== "idle" ? (
					<Opening coolAt={coolAt} opening={firing.opening} phase={phase} />
				) : (
					<Temperature
						target
						value={state?.running ? state.target_temperature : undefined}
					/>
				)}
			</div>
			{firing && interrupted ? (
				<InterruptedFiring
					connected={connected}
					onDiscard={openDiscard}
					onResume={openResume}
					state={{ ...firing, recovery: interrupted }}
				/>
			) : (
				<Firing
					confirmed={confirmed}
					connection={connection}
					onRetry={focusHeading}
					onStop={openStop}
					record={record}
					state={firing}
					unbrokenSince={unbrokenSince}
					updatedAt={dataUpdatedAt}
				/>
			)}
			{confirm === "stop" ? (
				<StopFiringDialog
					focusOnDone={heading}
					onClose={closeConfirm}
					state={firing}
				/>
			) : null}
			{confirm === "resume" ? (
				<ResumeFiringDialog
					connected={connected}
					focusOnDone={heading}
					onClose={closeConfirm}
					state={firing}
				/>
			) : null}
			{confirm === "discard" ? (
				<DiscardFiringDialog
					focusOnDone={heading}
					onClose={closeConfirm}
					state={firing}
				/>
			) : null}
		</>
	);
}
