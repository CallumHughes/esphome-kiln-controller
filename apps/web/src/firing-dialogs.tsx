import type {
	KilnState,
	ScheduleRequest,
} from "@esphome-kiln-controller/contract";
import { CircleAlert, WifiOff } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useState } from "react";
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
import { Button } from "@/components/ui/button";
import {
	describeFiringError,
	useCancelFiring,
	useStartFiring,
} from "@/lib/firing";
import { firingIdentity, useKilnState } from "@/lib/kiln-state";
import { localTimeFormatter } from "@/lib/local-time";
import { formatDuration, schedulePlot } from "@/lib/schedule-plot";
import { touch } from "./schedule-dialogs";

function FiringError({
	error,
	kind,
}: {
	error: unknown;
	kind: "start" | "stop";
}) {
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

function FiringDialog({
	busy,
	children,
	description,
	errors,
	identity,
	onClose,
	title,
}: {
	busy: boolean;
	children: ReactNode;
	description: ReactNode;
	errors: ReactNode;
	identity: string | undefined;
	onClose: () => void;
	title: ReactNode;
}) {
	const changed = useFiringChanged(identity);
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
			<AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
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

function stepOf(state: KilnState) {
	const count = state.schedule.steps.length;
	return state.step >= count
		? "finishing"
		: `step ${state.step + 1} of ${count}`;
}

// Bind the confirmation to its first reading. Failed polls don't establish
// a change. Once invalidated, even an identical later firing needs a new dialog.
function useFiringChanged(identity: string | undefined) {
	const [original, setOriginal] = useState<string | null | undefined>(identity);
	if (identity !== undefined && original !== null && identity !== original) {
		setOriginal(original === undefined ? identity : null);
	}
	return original === null;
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
		const running = state.schedule.name
			? `“${state.schedule.name}”`
			: "Another schedule";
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

	let description: ReactNode = "Checking the kiln…";
	let notice: ReactNode = null;
	const ready = state !== undefined && typeof state.temperature === "number";
	if (isError && isFetchedAfterMount) {
		description = "The kiln must be reachable to start a firing.";
		notice = (
			<Alert variant="destructive">
				<WifiOff aria-hidden />
				<AlertTitle>Could not reach the kiln.</AlertTitle>
				<AlertDescription>Retrying automatically.</AlertDescription>
			</Alert>
		);
	} else if (state && !ready) {
		description =
			"The kiln has no temperature reading yet, so it can't start a firing.";
	} else if (ready) {
		const from = Math.round(state.temperature as number);
		const steps = schedule.schedule.length;
		const duration = schedulePlot(schedule.schedule, from).durationSeconds;
		// From the latest reading, so the finish moves on with each poll.
		const now = dataUpdatedAt / 1000;
		const finish = new Date((now + duration) * 1000);
		description = (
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
	return (
		<FiringDialog
			busy={busy}
			description={description}
			errors={errors}
			identity={state && firingIdentity(state)}
			onClose={onClose}
			title={<>Start {name}?</>}
		>
			{notice}
			{footer(
				<Button
					className={touch}
					disabled={busy || !ready}
					onClick={confirmStart}
				>
					{start.isPending ? "Starting…" : "Start firing"}
				</Button>
			)}
		</FiringDialog>
	);
}

/** Confirms stopping the firing on Status. */
export function StopFiringDialog({
	state,
	onClose,
	onStopped,
}: {
	state?: KilnState;
	onClose: () => void;
	/** After a confirmed stop, which removes the Stop button focus returns to. */
	onStopped: () => void;
}) {
	const stop = useCancelFiring();
	const { mutate } = stop;
	const confirm = useCallback(
		() =>
			mutate(undefined, {
				onSuccess: () => {
					onClose();
					onStopped();
				},
			}),
		[mutate, onClose, onStopped]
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
			identity={state ? firingIdentity(state) : "unknown"}
			onClose={onClose}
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
