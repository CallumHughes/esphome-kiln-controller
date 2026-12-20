import type {
	KilnState,
	ScheduleRequest,
} from "@esphome-kiln-controller/contract";
import { CircleAlert, WifiOff } from "lucide-react";
import type { ComponentProps, ReactNode, RefObject } from "react";
import { useCallback, useRef, useState } from "react";
import { Link } from "react-router";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import type { FiringAction } from "@/lib/firing";
import {
	describeFiringError,
	isEndFailed,
	useCancelFiring,
	useDiscardFiring,
	useResumeFiring,
	useStartFiring,
} from "@/lib/firing";
import { firingIdentity, useKilnState } from "@/lib/kiln-state";
import { localTimeFormatter } from "@/lib/local-time";
import { describeRecoveryReason } from "@/lib/recovery";
import { formatDuration, schedulePlot } from "@/lib/schedule-plot";
import { touch } from "./schedule-dialogs";

function FiringError({ error, kind }: { error: unknown; kind: FiringAction }) {
	if (!error) {
		return null;
	}
	return (
		<Alert variant="destructive">
			<CircleAlert aria-hidden />
			<AlertDescription>{describeFiringError(error, kind)}</AlertDescription>
		</Alert>
	);
}

type StopRequest = Pick<
	ReturnType<typeof useCancelFiring>,
	"isPending" | "error"
>;

function FiringDialog({
	busy,
	children,
	description,
	errors,
	finalFocus,
	identity,
	onClose,
	stop,
	title,
}: {
	busy: boolean;
	children: ReactNode;
	description: ReactNode;
	errors: ReactNode;
	finalFocus?: ComponentProps<typeof AlertDialogContent>["finalFocus"];
	/** A stop can clear the running state before reporting a persistence failure. */
	stop?: StopRequest;
	identity: string | undefined;
	onClose: () => void;
	title: ReactNode;
}) {
	const changed = useFiringChanged(identity, stop);
	const heading = changed ? "The firing has changed" : title;
	const message = changed
		? "Close this dialog and check the current firing before continuing."
		: description;
	const onOpenChange = useCallback(
		(open: boolean) => {
			if (!open) {
				onClose();
			}
		},
		[onClose]
	);
	return (
		// A request in flight can't be dismissed: its answer must be shown.
		<AlertDialog onOpenChange={busy ? undefined : onOpenChange} open>
			<AlertDialogContent
				className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
				finalFocus={finalFocus}
			>
				<AlertDialogHeader className="min-w-0">
					<AlertDialogTitle className="wrap-anywhere">
						{heading}
					</AlertDialogTitle>
					<AlertDialogDescription className="wrap-anywhere">
						{message}
					</AlertDialogDescription>
				</AlertDialogHeader>
				{errors}
				{changed ? (
					<AlertDialogFooter>
						<AlertDialogCancel className={touch} disabled={busy}>
							Close
						</AlertDialogCancel>
					</AlertDialogFooter>
				) : (
					children
				)}
			</AlertDialogContent>
		</AlertDialog>
	);
}

/**
 * Moves focus to `target` when a confirmed action closes the dialog, since the
 * action removes the button focus would return to. The dialog's own close does
 * it: focusing earlier, while the modal is still open, loses to its focus
 * handling. Other closes return focus as usual.
 */
function useFocusOnDone(target: RefObject<HTMLElement | null>) {
	const done = useRef<boolean>(false);
	const finalFocus = useCallback(
		() => (done.current ? target.current : true),
		[target]
	);
	const markDone = useCallback(() => {
		done.current = true;
	}, []);
	return { finalFocus, markDone };
}

function stepOf(state: KilnState) {
	const count = state.schedule.steps.length;
	return state.step >= count
		? "finishing"
		: `step ${state.step + 1} of ${count}`;
}

const stopping = Symbol("idle while stopping");

// Bind the confirmation to its first reading. Failed polls don't establish
// a change. Once invalidated, even an identical later firing needs a new dialog.
function useFiringChanged(identity: string | undefined, stop?: StopRequest) {
	const [original, setOriginal] = useState<
		string | typeof stopping | null | undefined
	>(identity);
	if (original === null) {
		return true;
	}
	// Idle can arrive before the cancel response. Hide actions until we
	// know whether the stop needs a retry. Any subsequent firing spends it.
	if (original === stopping) {
		if (identity !== undefined && identity !== "idle") {
			setOriginal(null);
		} else if (!stop?.isPending) {
			setOriginal(isEndFailed(stop?.error) ? "idle" : null);
		}
		return true;
	}
	if (identity !== undefined && original !== identity) {
		if (original === undefined) {
			setOriginal(identity);
		} else if (identity === "idle" && stop) {
			setOriginal(stopping);
		} else {
			setOriginal(null);
		}
	}
	return false;
}

function firingName(name: string, fallback: string) {
	return name ? `“${name}”` : fallback;
}

/** What starting `schedule` would do, given the kiln's latest reading. */
function startDescription(
	schedule: ScheduleRequest,
	unreachable: boolean,
	now: number,
	state?: KilnState
): ReactNode {
	if (unreachable) {
		return "The kiln must be reachable to start a firing.";
	}
	if (!state) {
		return "Checking the kiln…";
	}
	if (typeof state.temperature !== "number") {
		return "The kiln has no temperature reading yet, so it can't start a firing.";
	}
	const from = Math.round(state.temperature);
	const steps = schedule.schedule.length;
	const duration = schedulePlot(schedule.schedule, from).durationSeconds;
	const finish = new Date((now + duration) * 1000);
	return (
		<>
			The kiln turns its heater on and fires from about {from} °C through{" "}
			{steps === 1 ? "1 step" : `${steps} steps`}, taking about{" "}
			{formatDuration(duration)}. Estimated finish:{" "}
			<time dateTime={finish.toISOString()}>
				{localTimeFormatter(now, duration).full(duration)}
			</time>
			.
		</>
	);
}

/**
 * Confirms starting a saved schedule. Mounted only while open, so each
 * opening waits for a fresh reading. While another firing runs it offers to
 * stop that one instead, and the user then confirms the start separately.
 */
export function StartFiringDialog({
	onClose,
	onStarted,
	schedule,
}: {
	onClose: () => void;
	onStarted: () => void;
	schedule: ScheduleRequest;
}) {
	const { data, dataUpdatedAt, isError, isFetchedAfterMount, isStale } =
		useKilnState({ refetchOnMount: "always" });
	const start = useStartFiring();
	const stop = useCancelFiring();
	const busy = start.isPending || stop.isPending;
	const state =
		isFetchedAfterMount && !isError && !isStale ? data?.state : undefined;

	const { mutate: startMutate } = start;
	const { mutate: stopMutate } = stop;
	const confirmStart = useCallback(() => {
		startMutate(
			{ name: schedule.name, schedule: schedule.schedule },
			{ onSuccess: onStarted }
		);
	}, [onStarted, schedule, startMutate]);
	const confirmStop = useCallback(() => {
		// Reopen to start. A second tap on Stop must never confirm Start.
		stopMutate(undefined, { onSuccess: onClose });
	}, [onClose, stopMutate]);

	const name = `“${schedule.name}”`;
	const footer = (action: ReactNode, dismiss = "Don't start") => (
		<AlertDialogFooter>
			<AlertDialogCancel className={touch} disabled={busy}>
				{dismiss}
			</AlertDialogCancel>
			{action}
		</AlertDialogFooter>
	);
	const errors = (
		<>
			<FiringError error={start.error} kind="start" />
			<FiringError error={stop.error} kind="stop" />
		</>
	);

	if (state?.running) {
		const running = firingName(state.schedule.name, "Another schedule");
		return (
			<FiringDialog
				busy={busy}
				description={
					<>
						{running} is firing ({stepOf(state)}). Stop it before starting{" "}
						{name}. Stopping turns the heater off and can't be undone. Select
						Start firing again when you're ready.
					</>
				}
				errors={errors}
				identity={firingIdentity(state)}
				onClose={onClose}
				title="The kiln is already firing"
			>
				{footer(
					<Button
						className={touch}
						disabled={busy}
						onClick={confirmStop}
						variant="destructive"
					>
						{stop.isPending ? "Stopping…" : "Stop firing"}
					</Button>,
					"Keep firing"
				)}
			</FiringDialog>
		);
	}

	if (state?.recovery) {
		const interrupted = firingName(state.recovery.schedule.name, "A firing");
		return (
			<FiringDialog
				busy={busy}
				description={
					<>
						{interrupted} was interrupted by a reset and is awaiting review.
						Resume or discard it on Status before starting {name}.
					</>
				}
				errors={errors}
				identity={firingIdentity(state)}
				onClose={onClose}
				title="An interrupted firing is awaiting review"
			>
				{footer(
					<Link className={buttonVariants({ className: touch })} to="/status">
						Review on Status
					</Link>,
					"Close"
				)}
			</FiringDialog>
		);
	}

	const unreachable = isError && isFetchedAfterMount;
	const ready = typeof state?.temperature === "number";
	return (
		<FiringDialog
			busy={busy}
			description={startDescription(
				schedule,
				unreachable,
				dataUpdatedAt / 1000,
				state
			)}
			errors={errors}
			identity={state && firingIdentity(state)}
			onClose={onClose}
			stop={stop}
			title={<>Start {name}?</>}
		>
			{unreachable ? (
				<Alert variant="destructive">
					<WifiOff aria-hidden />
					<AlertTitle>Could not reach the kiln.</AlertTitle>
					<AlertDescription>Retrying automatically.</AlertDescription>
				</Alert>
			) : null}
			{footer(
				isEndFailed(start.error) || isEndFailed(stop.error) ? (
					<Button
						className={touch}
						disabled={busy}
						onClick={confirmStop}
						variant="destructive"
					>
						{stop.isPending ? "Stopping…" : "Stop last firing"}
					</Button>
				) : (
					<Button
						className={touch}
						disabled={busy || !ready}
						onClick={confirmStart}
					>
						{start.isPending ? "Starting…" : "Start firing"}
					</Button>
				)
			)}
		</FiringDialog>
	);
}

/** Confirms stopping the firing on Status. */
export function StopFiringDialog({
	state,
	onClose,
	focusOnDone,
}: {
	state?: KilnState;
	onClose: () => void;
	/** Takes focus after a confirmed stop, which removes the button focus returns to. */
	focusOnDone: RefObject<HTMLElement | null>;
}) {
	const stop = useCancelFiring();
	const { mutate } = stop;
	const { finalFocus, markDone } = useFocusOnDone(focusOnDone);
	const confirm = useCallback(
		() =>
			mutate(undefined, {
				onSuccess: () => {
					markDone();
					onClose();
				},
			}),
		[mutate, markDone, onClose]
	);
	const name = state?.schedule.name;
	return (
		<FiringDialog
			busy={stop.isPending}
			description={
				state
					? "The heater turns off and this firing can't be resumed."
					: "The kiln's status is unknown. This stops any current firing and turns the heater off."
			}
			errors={<FiringError error={stop.error} kind="stop" />}
			finalFocus={finalFocus}
			identity={state ? firingIdentity(state) : "unknown"}
			onClose={onClose}
			stop={stop}
			title={name ? `Stop “${name}”?` : "Stop firing?"}
		>
			<AlertDialogFooter>
				<AlertDialogCancel className={touch} disabled={stop.isPending}>
					Keep firing
				</AlertDialogCancel>
				<Button
					className={touch}
					disabled={stop.isPending}
					onClick={confirm}
					variant="destructive"
				>
					{stop.isPending ? "Stopping…" : "Stop firing"}
				</Button>
			</AlertDialogFooter>
		</FiringDialog>
	);
}

/** Why an interrupted firing can't be resumed, one sentence per reason. */
export function RecoveryReasons({
	id,
	reasons,
}: {
	id?: string;
	reasons: string[];
}) {
	return (
		<Alert id={id}>
			<CircleAlert aria-hidden />
			<AlertTitle>This firing can't be resumed now.</AlertTitle>
			<AlertDescription>
				<ul className="list-disc ps-4">
					{reasons.map((reason) => (
						<li key={reason}>{describeRecoveryReason(reason)}</li>
					))}
				</ul>
			</AlertDescription>
		</Alert>
	);
}

/**
 * Confirms resuming an interrupted firing on Status. Sends the id of the
 * firing the dialog opened with, and is spent if that firing changes.
 */
export function ResumeFiringDialog({
	connected,
	onClose,
	focusOnDone,
	state,
}: {
	/** Whether the latest request for the state succeeded. */
	connected: boolean;
	onClose: () => void;
	/** Takes focus after a confirmed resume, which removes the button focus returns to. */
	focusOnDone: RefObject<HTMLElement | null>;
	state?: KilnState;
}) {
	const resume = useResumeFiring();
	const [reviewed] = useState(state?.recovery);
	const { mutate } = resume;
	const { finalFocus, markDone } = useFocusOnDone(focusOnDone);
	const confirm = useCallback(() => {
		if (reviewed) {
			mutate(reviewed.id, {
				onSuccess: () => {
					markDone();
					onClose();
				},
			});
		}
	}, [mutate, markDone, onClose, reviewed]);
	const recovery = state?.recovery;
	const saved = reviewed?.checkpoint;
	const target = saved ? reviewed?.schedule.steps[saved.step]?.[1] : undefined;
	const checkpoint = target === undefined ? null : saved;
	const name = reviewed?.schedule.name;
	const count = reviewed?.schedule.steps.length ?? 0;
	const ready = connected && recovery?.eligible === true && Boolean(checkpoint);
	let notice: ReactNode = null;
	if (recovery && !recovery.eligible) {
		notice = <RecoveryReasons reasons={recovery.reasons} />;
	} else if (!connected) {
		notice = (
			<Alert variant="destructive">
				<WifiOff aria-hidden />
				<AlertTitle>Could not reach the kiln.</AlertTitle>
				<AlertDescription>
					The kiln must be reachable to resume a firing. Retrying automatically.
				</AlertDescription>
			</Alert>
		);
	}
	return (
		<FiringDialog
			busy={resume.isPending}
			description={
				checkpoint ? (
					<>
						The firing resumes at step {checkpoint.step + 1} of {count} and the
						heater switches on.
					</>
				) : (
					"The kiln has no record of where this firing stopped."
				)
			}
			errors={<FiringError error={resume.error} kind="resume" />}
			finalFocus={finalFocus}
			identity={state ? firingIdentity(state) : undefined}
			onClose={onClose}
			title={name ? `Resume “${name}”?` : "Resume firing?"}
		>
			{checkpoint ? (
				<ul className="text-muted-foreground list-disc ps-4 text-sm">
					{checkpoint.phase === "hold" ? (
						<li>
							The kiln returns to the hold's target of {target} °C at the step's
							ramp rate, then holds for the{" "}
							{formatDuration(checkpoint.hold_remaining)} that were left. Time
							the kiln was off doesn't count towards the hold.
						</li>
					) : (
						<li>
							The ramp restarts from the kiln's current temperature, at the
							step's rate.
						</li>
					)}
					<li>The steps after it run as planned.</li>
				</ul>
			) : null}
			{notice}
			<AlertDialogFooter>
				<AlertDialogCancel className={touch} disabled={resume.isPending}>
					Don't resume
				</AlertDialogCancel>
				<Button
					className={touch}
					disabled={resume.isPending || !ready}
					onClick={confirm}
				>
					{resume.isPending ? "Resuming…" : "Resume firing"}
				</Button>
			</AlertDialogFooter>
		</FiringDialog>
	);
}

/** Confirms discarding an interrupted firing on Status. */
export function DiscardFiringDialog({
	onClose,
	focusOnDone,
	state,
}: {
	onClose: () => void;
	/** Takes focus after a confirmed discard, which removes the button focus returns to. */
	focusOnDone: RefObject<HTMLElement | null>;
	state?: KilnState;
}) {
	const discard = useDiscardFiring();
	const [reviewed] = useState(state?.recovery);
	const { mutate } = discard;
	const { finalFocus, markDone } = useFocusOnDone(focusOnDone);
	const confirm = useCallback(
		() =>
			mutate(undefined, {
				onSuccess: () => {
					markDone();
					onClose();
				},
			}),
		[mutate, markDone, onClose]
	);
	const name = reviewed?.schedule.name;
	return (
		<FiringDialog
			busy={discard.isPending}
			description="The kiln forgets this firing, so it can't be resumed. The heater stays off."
			errors={<FiringError error={discard.error} kind="discard" />}
			finalFocus={finalFocus}
			identity={state ? firingIdentity(state) : undefined}
			onClose={onClose}
			title={name ? `Discard “${name}”?` : "Discard the interrupted firing?"}
		>
			<AlertDialogFooter>
				<AlertDialogCancel className={touch} disabled={discard.isPending}>
					Keep for review
				</AlertDialogCancel>
				<Button
					className={touch}
					disabled={discard.isPending}
					onClick={confirm}
					variant="destructive"
				>
					{discard.isPending ? "Discarding…" : "Discard firing"}
				</Button>
			</AlertDialogFooter>
		</FiringDialog>
	);
}
